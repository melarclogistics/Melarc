import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { extensionOffer } from '../../../../test-support/confirmation-fixture';
import { errorResponse, json, type FakeApi } from '../../../../test-support/fake-api';
import { narrowRoom, restoreRoom } from '../../../../test-support/narrow-room';
import {
  createdRun,
  dayInDays,
  digitsOfDay,
  orderId,
  OTHER_HUB_ID,
  PLANNING_HUB_ID,
  PLANNING_HUBS,
  poolItem,
  poolPage,
  reviewedOf,
  ZONE_LABONE,
  ZONE_OSU,
} from '../../../../test-support/planning-fixture';
import { openPlanning } from '../../../../test-support/planning-world';
import type { renderApp } from '../../../../test-support/render-app';
import { todayText } from '../../../../platform/time/format-time';
import { clearPlanningDrafts } from './planning-drafts';

/**
 * The planning workspace and a visit that changed after it was chosen (SLICE-002, Batch 10, B9-05), and the words of a parcel that a number was typed into (B9-07). **A visit is chosen whole.** When the pool
 * is read again and says something else of it (a parcel left it, two joined another visit, a parcel came into it, a parcel is on a run, the parcel is gone from a pool that was read whole) it is told as
 * changed where it is drawn, and **a changed visit is never saved, never merged and never silently dropped**: the officer chooses it again as it is now, or takes it out. The server's own check at the save is
 * the last word, and is not touched.
 */
const OSU = { id: ZONE_OSU, name: 'Osu', locality: 'Osu' };
const LABONE = { id: ZONE_LABONE, name: 'Labone', locality: 'Labone' };

/** A parcel of a visit as the server lists it: the visit is the letter of the parcel whose id is its key, and every parcel of a visit has the recipient's name. */
const item = (letter: string, visit: string, size: number, zone: typeof OSU = OSU) =>
  poolItem({ letter, visit, visitSize: size, zone, name: `Recipient ${visit.toUpperCase()}` });

const A = poolItem({ letter: 'a', zone: OSU });
const D = poolItem({ letter: 'd', zone: OSU });
const E = poolItem({ letter: 'e', zone: OSU });
const F = poolItem({ letter: 'f', zone: LABONE });

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
  clearPlanningDrafts();
  restoreRoom();
});

type Handlers = Record<string, (request: Request) => Response | Promise<Response>>;

const open = (handlers: Handlers = {}, path = '/delivery-runs/new') => {
  const world = openPlanning(path, {
    handlers: { 'GET /ready-pool': pools([A, D, E]), ...handlers },
  });
  api = world.api;
  return world.view;
};

/** The pool as the server pages it, one read after another: the first read gives the first pool, the next read the second, and the last is given again. */
function pools(...reads: readonly (readonly unknown[])[]): () => Response {
  let calls = 0;
  return () => {
    const read = reads[Math.min(calls, reads.length - 1)] ?? [];
    calls += 1;
    return json(200, poolPage(read));
  };
}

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
const refresh = (view: ReturnType<typeof renderApp>) =>
  view.user.click(screen.getByRole('button', { name: 'Refresh' }));
const saveButton = () => screen.getByRole('button', { name: 'Save as a draft run' });
const load = () =>
  screen.getByRole('list', { name: 'The visits chosen, in the order of the stops' });
const poolTable = () => screen.getByRole('table', { name: 'Visits in the ready pool' });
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
/** The form is submitted as the page's own handler gets it, whatever the button looks like: Enter in a field of the form, or a button that was forced. */
const submitForm = () => {
  const form = saveButton().closest('form');
  if (form === null) throw new Error('The save is not in a form.');
  fireEvent.submit(form);
};
const againName = (name: string) => `Choose the visit of ${name} again, as it is now`;
const outName = (name: string) => `Take the visit of ${name} out of the run`;

/** Two parcels of one recipient, a visit of two, and what the pool says of them after one of them left it: a visit each. */
const P = item('p', 'p', 2);
const Q = item('q', 'p', 2);
const SPLIT = [item('p', 'p', 1), item('q', 'q', 1)];

/** The page after the officer chose the visit of Recipient P and the pool was read again. */
async function chosenThenChanged(
  next: readonly unknown[],
  options: { readonly path?: string; readonly handlers?: Handlers } = {},
): Promise<ReturnType<typeof renderApp>> {
  const view = open({ 'GET /ready-pool': pools([P, Q], next), ...options.handlers }, options.path);
  await choose(view, 'Recipient P');
  expect(await chosenText('1 visit and 2 parcels chosen (proposed, not saved)')).toBeVisible();
  await refresh(view);
  return view;
}

describe('a visit that a parcel left (a split)', () => {
  // Break caught (B9-05): a visit that no longer exists as chosen read as whole (the parcels held as many as the size the pool now gives) and saved, with nothing said to the officer.
  it('is flagged in the load and in the pool row, in words, with the two ways forward, and the save is blocked', async () => {
    await chosenThenChanged(SPLIT);

    const flagged = await within(load()).findByText(
      'A parcel of this visit moved to another visit.',
    );
    expect(flagged).toBeVisible();
    expect(
      within(load()).getByText('This visit now has 1 parcel, you chose it with 2.'),
    ).toBeVisible();
    // The row of the pool says it where it is drawn, too.
    expect(
      within(poolTable()).getByText('A parcel of this visit moved to another visit.'),
    ).toBeVisible();
    expect(
      within(poolTable()).getByText('This visit now has 1 parcel, you chose it with 2.'),
    ).toBeVisible();

    // Two ways forward, and no other: choose it again as it is now, or take it out.
    expect(within(load()).getByRole('button', { name: againName('Recipient P') })).toBeEnabled();
    expect(within(load()).getByRole('button', { name: outName('Recipient P') })).toBeEnabled();
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText(/A visit you chose has changed since you chose it/)).toBeVisible();
    expect(saves()).toHaveLength(0);
  });

  // Break caught: a choice made again that merges (a parcel that left stays in the visit), or loses the visit, or leaves the flag.
  it('is chosen again as the pool has it now: its parcels are the parcels of its key, the flag goes, and the save sends them', async () => {
    const view = await chosenThenChanged(SPLIT);
    await within(load()).findByText('A parcel of this visit moved to another visit.');

    await view.user.click(within(load()).getByRole('button', { name: againName('Recipient P') }));

    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    expect(screen.queryByText(/moved to another visit/)).toBeNull();
    expect(screen.queryByText(/Changed since you chose it/)).toBeNull();
    // The press went with its control: the focus is on the visit still, and not on the top of the page.
    expect(within(load()).getByRole('button', { name: outName('Recipient P') })).toHaveFocus();
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
  });

  // Break caught: a visit chosen again that is saved as it was before (the parcel that left still in the run), or a save that sends anything but the parcels the officer now sees chosen.
  it('is saved once chosen again, with the parcels it has now', async () => {
    const view = await chosenThenChanged(SPLIT, {
      handlers: {
        'POST /delivery-runs': () => json(201, createdRun([orderId('p')], 'n', todayText())),
      },
    });
    await within(load()).findByText('A parcel of this visit moved to another visit.');
    await view.user.click(within(load()).getByRole('button', { name: againName('Recipient P') }));
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
    await view.user.click(saveButton());
    await waitFor(() => {
      expect(saves()).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      order_ids: [orderId('p')],
      service_date: todayText(),
      reviewed: reviewedOf(['p']),
    });
  });

  // Break caught: the search's "Choose its visit" bringing a visit chosen already up to date with parcels the officer never saw, or doing nothing for a visit that changed, so that the officer's other way in does not repair it.
  it('is chosen again by choosing its visit from a search result, as the pool has it now', async () => {
    const view = await chosenThenChanged(SPLIT, {
      handlers: {
        'POST /ops/lookup': () =>
          json(200, {
            items: [
              {
                kind: 'RECIPIENT_CONFIRMATION',
                id: orderId('p'),
                code: 'ACC-OR-PPP222',
                title: 'Recipient P',
                state: 'AWAITING_ATTEMPT',
                service_date: todayText(),
              },
            ],
          }),
      },
    });
    await within(load()).findByText('A parcel of this visit moved to another visit.');

    await view.user.type(
      screen.getByRole('searchbox', { name: /Search the pool/ }),
      'Recipient{Enter}',
    );
    await view.user.click(
      await screen.findByRole('button', { name: 'Choose the visit of ACC-OR-PPP222' }),
    );

    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    expect(screen.queryByText(/moved to another visit/)).toBeNull();
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
  });

  // Break caught: a way forward that is no way out: the visit taken out leaves the flag on the page, or its parcels in the run.
  it('is taken out, and the save is open again for what is left', async () => {
    const view = open({ 'GET /ready-pool': pools([P, Q, A], [...SPLIT, A]) });
    await choose(view, 'Recipient P');
    await choose(view, 'Recipient A');
    await refresh(view);
    await within(load()).findByText('A parcel of this visit moved to another visit.');
    expect(saveButton()).toBeDisabled();

    await view.user.click(within(load()).getByRole('button', { name: outName('Recipient P') }));

    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    expect(screen.queryByText(/Changed since you chose it/)).toBeNull();
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
  });
});

describe('a visit that was regrouped', () => {
  const REGROUPED = [item('o', 'o', 3), item('p', 'o', 3), item('q', 'o', 3)];

  // Break caught: two parcels that joined a visit with a third taken as nothing, because no row of the pool carries the key the visit was chosen under.
  it('is flagged though no row carries its key, and is chosen again as the visit its parcels are in now', async () => {
    const view = await chosenThenChanged(REGROUPED);

    expect(
      await within(load()).findByText('2 parcels of this visit moved to another visit.'),
    ).toBeVisible();
    expect(saveButton()).toBeDisabled();
    // The visit they are in now is in the pool, and not chosen.
    expect(
      screen.getByRole('checkbox', { name: 'Choose the visit of Recipient O' }),
    ).not.toBeChecked();

    await view.user.click(within(load()).getByRole('button', { name: againName('Recipient P') }));

    expect(await chosenText('1 visit and 3 parcels chosen (proposed, not saved)')).toBeVisible();
    expect(
      within(load()).getByRole('list', { name: 'Parcels of the visit of Recipient O' }),
    ).toBeVisible();
    expect(screen.queryByText(/moved to another visit/)).toBeNull();
  });
});

describe('a visit that grew', () => {
  const GREW = [item('p', 'p', 3), item('q', 'p', 3), item('r', 'p', 3)];

  // Break caught: a parcel that came into a visit after it was whole added to it without a word, and its new size adopted, so that a visit chosen as two is saved as three.
  it('is flagged with the size it was chosen with, keeps the parcels the officer chose, and is chosen again with the new one', async () => {
    const view = await chosenThenChanged(GREW);

    expect(
      await within(load()).findByText('This visit now has 3 parcels, you chose it with 2.'),
    ).toBeVisible();
    expect(
      within(
        screen.getByRole('list', { name: 'Parcels of the visit of Recipient P' }),
      ).getAllByRole('listitem'),
    ).toHaveLength(2);
    expect(saveButton()).toBeDisabled();

    await view.user.click(within(load()).getByRole('button', { name: againName('Recipient P') }));

    expect(await chosenText('1 visit and 3 parcels chosen (proposed, not saved)')).toBeVisible();
    expect(
      within(
        screen.getByRole('list', { name: 'Parcels of the visit of Recipient P' }),
      ).getAllByRole('listitem'),
    ).toHaveLength(3);
  });
});

describe('what a read that was not whole cannot prove', () => {
  // Break caught: every visit chosen on another page flagged gone at each refresh, because the page that lists it was not read again.
  it('flags nothing when a parcel is not on the first page of the pool that was read again', async () => {
    const view = open({
      'GET /ready-pool': (() => {
        let calls = 0;
        return () => {
          calls += 1;
          return json(200, poolPage(calls === 1 ? [A, D] : [D], 'second'));
        };
      })(),
    });
    await choose(view, 'Recipient A');

    await refresh(view);
    await waitFor(() => {
      expect(
        screen.queryByRole('checkbox', { name: 'Choose the visit of Recipient A' }),
      ).toBeNull();
    });

    expect(
      within(load()).getByRole('list', { name: 'Parcels of the visit of Recipient A' }),
    ).toBeVisible();
    expect(screen.queryByText(/no longer in the pool/i)).toBeNull();
    expect(screen.queryByText(/Changed since you chose it/)).toBeNull();
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
  });

  // Break caught: a visit of another zone, or in no place that was asked for, flagged gone by a read that was narrowed to a zone or a place and so never could have listed it; and the rule widened or narrowed away.
  it('flags nothing for a parcel a read narrowed to another zone or to a place does not list, and flags it where the read of its own zone lacks it', async () => {
    const byQuery = (request: Request): Response => {
      const query = new URL(request.url).searchParams;
      if (query.get('locality') === 'Labone' || query.get('zone') === ZONE_LABONE) {
        return json(200, poolPage([F]));
      }
      if (query.get('zone') === ZONE_OSU) return json(200, poolPage([D]));
      return json(200, poolPage([A, D, F]));
    };
    const view = open({ 'GET /ready-pool': byQuery });
    await choose(view, 'Recipient A');

    const gone = (name: string) =>
      waitFor(() => {
        expect(screen.queryByRole('checkbox', { name: `Choose the visit of ${name}` })).toBeNull();
      });

    // Another zone: Recipient A is not in it, and nothing is said.
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'Labone');
    await gone('Recipient A');
    expect(screen.getByRole('checkbox', { name: 'Choose the visit of Recipient F' })).toBeVisible();
    expect(screen.queryByText(/Changed since you chose it/)).toBeNull();
    expect(screen.queryByText(/no longer in the pool/i)).toBeNull();
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });

    // A place: the read is narrowed to it, so it proves nothing of a parcel of another place.
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'All zones');
    expect(
      await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient A' }),
    ).toBeChecked();
    await view.user.selectOptions(
      screen.getByRole('combobox', { name: 'Place within the zone' }),
      'Labone',
    );
    await gone('Recipient A');
    expect(screen.getByRole('checkbox', { name: 'Choose the visit of Recipient F' })).toBeVisible();
    expect(screen.queryByText(/no longer in the pool/i)).toBeNull();

    // The zone the parcel is in, read whole, does not list it: that is the proof the page already took.
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'Osu');
    expect(
      await within(load()).findByText('A parcel of this visit is no longer in the pool.'),
    ).toBeVisible();
  });
});

describe('a parcel that another officer claimed', () => {
  // Break caught: a parcel that is no longer in the pool saved with the visit, or told in the words of another change, or offered a way forward that cannot work.
  it('is flagged with its own words when the pool read whole no longer lists it, and the visit can only be taken out', async () => {
    const view = open({ 'GET /ready-pool': pools([A, D, E], [A, E]) });
    await choose(view, 'Recipient A');
    await choose(view, 'Recipient D');
    await refresh(view);

    expect(
      await within(load()).findByText('A parcel of this visit is no longer in the pool.'),
    ).toBeVisible();
    // The parcel is marked too, as the page marked it before.
    expect(
      screen.getByText(/No longer in the pool: it may be on another run, or held/),
    ).toBeVisible();
    expect(within(load()).queryByRole('button', { name: againName('Recipient D') })).toBeNull();
    expect(saveButton()).toBeDisabled();

    await view.user.click(within(load()).getByRole('button', { name: outName('Recipient D') }));
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
    expect(screen.queryByText(/no longer in the pool/i)).toBeNull();
  });

  // Break caught: the server's own check at the save replaced by the page's: a parcel that was claimed after the pool was read must still be refused by the server and drawn on the parcel.
  it('is refused by the server at the save when the page did not know, and the refusal is drawn on the parcel', async () => {
    const view = open({
      'POST /delivery-runs': () =>
        errorResponse(409, 'STATE_CONFLICT', {
          violations: [
            {
              in: 'body',
              pointer: '/order_ids/1',
              rule: 'already_on_a_run',
              code: 'STATE_CONFLICT',
              delivery_run_id: orderId('r'),
            },
          ],
        }),
    });
    await choose(view, 'Recipient A');
    await choose(view, 'Recipient D');
    await view.user.click(saveButton());

    await alertSaying(/Some parcels were put on another run while you chose/);
    const refused = screen.getByRole('list', { name: 'Parcels of the visit of Recipient D' });
    expect(within(refused).getByText('This parcel was put on another run.')).toBeVisible();
    expect(saves()).toHaveLength(1);
    expect(await bodyOf()).toEqual({
      order_ids: [orderId('a'), orderId('d')],
      service_date: todayText(),
      reviewed: reviewedOf(['a', 'd']),
    });
  });
});

describe('a parcel that a run saved here holds', () => {
  // Break caught: a parcel that is on a run the officer saved offered again in another draft, because the pool read had not caught up (or the draft was never looked at).
  it('is flagged in the draft that still holds it, with the run that holds it, and not as gone', async () => {
    const view = open({
      'GET /ready-pool': pools([A, D], [D]),
      'POST /delivery-runs': () => json(201, createdRun([orderId('a')], 'n', todayText())),
    });
    await choose(view, 'Recipient A');
    await view.user.click(screen.getByRole('button', { name: 'Start another run' }));
    await choose(view, 'Recipient A');
    await view.user.click(screen.getByRole('tab', { name: /Run 1/ }));
    await view.user.click(saveButton());
    expect(await screen.findByText('A saved run’s page')).toBeVisible();

    await act(async () => {
      await view.router.navigate('/delivery-runs/new');
    });

    await screen.findByRole('list', { name: 'The visits chosen, in the order of the stops' });
    expect(
      await within(load()).findByText('A parcel of this visit is on run ACC-DR-NNN333 now.'),
    ).toBeVisible();
    expect(screen.queryByText('A parcel of this visit is no longer in the pool.')).toBeNull();
    expect(saveButton()).toBeDisabled();
  });
});

describe('the visits that did not change', () => {
  // Break caught: the visits that did not change moved, rebuilt or emptied when another one is chosen again (their place, their order, or the reason the officer wrote).
  it('keep their place, their order and the officer’s reason when a visit is chosen again', async () => {
    const urgent = poolItem({ letter: 'h', zone: OSU, level: 3, facts: ['premium'] });
    const view = open({
      'GET /ready-pool': pools([urgent, A, D, P, Q], [urgent, A, D, ...SPLIT]),
      'POST /delivery-runs': () =>
        json(201, createdRun([orderId('d'), orderId('a'), orderId('p')], 'n', todayText())),
    });
    await choose(view, 'Recipient A');
    await choose(view, 'Recipient P');
    await choose(view, 'Recipient D');
    const control = (name: string) => screen.getByRole('button', { name });
    await view.user.click(control('Move the visit of Recipient D earlier'));
    await view.user.click(control('Move the visit of Recipient D earlier'));
    const reason = await screen.findByRole('textbox', {
      name: /Why is a higher-priority parcel of a zone left out/,
    });
    await view.user.type(reason, 'The road to Osu is shut until noon');
    const headings = () =>
      within(load())
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent);
    expect(headings()).toEqual(['1. Recipient D', '2. Recipient A', '3. Recipient P']);

    await refresh(view);
    await within(load()).findByText('A parcel of this visit moved to another visit.');
    // Only the visit that changed is told, and the others are as they were.
    expect(screen.getAllByText('A parcel of this visit moved to another visit.')).toHaveLength(2);
    await view.user.click(within(load()).getByRole('button', { name: againName('Recipient P') }));

    expect(await chosenText('3 visits and 3 parcels chosen (proposed, not saved)')).toBeVisible();
    expect(headings()).toEqual(['1. Recipient D', '2. Recipient A', '3. Recipient P']);
    expect(screen.getByRole('textbox', { name: /Why is a higher-priority parcel/ })).toHaveValue(
      'The road to Osu is shut until noon',
    );
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
    await view.user.click(saveButton());
    await waitFor(() => {
      expect(saves()).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      order_ids: [orderId('d'), orderId('a'), orderId('p')],
      service_date: todayText(),
      reviewed: reviewedOf(['d', 'a', 'p']),
      priority_reason: 'The road to Osu is shut until noon',
    });
  });
});

describe('a save that the page does not let through', () => {
  // Break caught (B9-05): the block only on the button, so that Enter in a field of the form, or a button that was forced, sent a changed visit to the server.
  it('is refused inside the submit for a visit that changed, with words and the focus on the visit, and nothing is sent', async () => {
    await chosenThenChanged(SPLIT);
    await within(load()).findByText('A parcel of this visit moved to another visit.');

    submitForm();

    const said = await alertSaying(/A visit you chose has changed since you chose it/);
    expect(said).toBeVisible();
    expect(within(load()).getByRole('button', { name: againName('Recipient P') })).toHaveFocus();
    expect(saves()).toHaveLength(0);
  });

  // Break caught: a visit whose other parcels were never read saved partial, which is what "a visit is chosen whole" forbids (the button was only held while a next page was being read).
  it('is refused for a visit that is not whole, whose rest the read cannot show, and is open again when it is', async () => {
    const byQuery = (request: Request): Response =>
      new URL(request.url).searchParams.get('zone') === ZONE_OSU
        ? json(200, poolPage([item('b', 'b', 2)]))
        : json(200, poolPage([item('b', 'b', 2), item('c', 'b', 2, LABONE)]));
    const view = open({ 'GET /ready-pool': byQuery });
    await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient B' });
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'Osu');
    await waitFor(() => {
      expect(screen.getByText(/1 read so far/)).toBeVisible();
    });
    await choose(view, 'Recipient B');
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText(/A visit you chose is not whole yet/)).toBeVisible();

    submitForm();

    await alertSaying(/A visit you chose is not whole yet/);
    expect(within(load()).getByRole('button', { name: outName('Recipient B') })).toHaveFocus();
    expect(saves()).toHaveLength(0);

    // The rest of the visit is read once every zone is shown, and the visit is whole.
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'All zones');
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
    expect(screen.queryByText(/A visit you chose is not whole yet/)).toBeNull();
  });

  // Break caught: the rest of a visit told as "being read" when nothing reads it (the pool has more pages, but the filter is on a zone that is not the visit's), so that the officer who cannot save is never told to show every zone.
  it('tells the officer to show every zone, and not that the rest is being read, when a filter is on another zone', async () => {
    const byQuery = (request: Request): Response | Promise<Response> => {
      const query = new URL(request.url).searchParams;
      if (query.get('zone') === ZONE_LABONE) return json(200, poolPage([F], 'more'));
      // The rest of the visit is on the second page, which is on its way.
      if (query.get('page_token') === 'second') return new Promise<Response>(() => undefined);
      return json(200, poolPage([item('b', 'b', 2), F], 'second'));
    };
    const view = open({ 'GET /ready-pool': byQuery });
    await choose(view, 'Recipient B');
    expect(
      await within(load()).findByText('Reading the other 1 of this visit from the pool…'),
    ).toBeVisible();

    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'Labone');

    expect(
      await within(load()).findByText('Show every zone to read the rest of this visit.'),
    ).toBeVisible();
    expect(within(load()).queryByText(/Reading the other/)).toBeNull();
  });

  // Break caught: a save sent while the pool is being read again, when a change the officer has not yet seen may be on its way, and one sent on a read that failed.
  it('is refused while the pool is being read again, and while its read failed, and nothing is sent', async () => {
    let reads = 0;
    const view = open({
      'GET /ready-pool': () => {
        reads += 1;
        if (reads === 1) return json(200, poolPage([A, D]));
        if (reads === 2) return new Promise<Response>(() => undefined);
        return json(200, poolPage([A, D]));
      },
    });
    await choose(view, 'Recipient A');
    await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => {
      expect(screen.getByText('Checking…')).toBeVisible();
    });
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText('The pool is being read. Save once it has been read.')).toBeVisible();

    submitForm();

    await alertSaying('The pool is being read. Save once it has been read.');
    expect(saves()).toHaveLength(0);
  });

  // Break caught: a save sent on a pool whose last read failed (what was chosen cannot be checked against it), or a save that stays shut once the pool has been read again.
  it('is refused when the read of the pool failed, and is open again once it is read', async () => {
    let reads = 0;
    const view = open({
      'GET /ready-pool': () => {
        reads += 1;
        return reads === 2 ? errorResponse(500, 'INTERNAL_ERROR') : json(200, poolPage([A, D]));
      },
    });
    await choose(view, 'Recipient A');
    await refresh(view);
    await waitFor(() => {
      expect(screen.getByText(/Refresh failed/)).toBeVisible();
    });
    const failed =
      'The pool could not be read, so what you chose cannot be checked against it. Press Refresh, then save.';
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText(failed)).toBeVisible();

    submitForm();

    await alertSaying(failed);
    expect(saves()).toHaveLength(0);

    await refresh(view);
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
    expect(screen.queryByText(failed)).toBeNull();
  });
});

describe('the pool, and a visit that changed', () => {
  // Break caught: the flag drawn on the builder alone, so that an officer who is only choosing in the pool is told nothing of a visit that changed.
  it('is flagged in the pool’s own page, with the way to the builder', async () => {
    await chosenThenChanged(SPLIT, { path: '/ready-pool' });

    expect(
      await within(load()).findByText('A parcel of this visit moved to another visit.'),
    ).toBeVisible();
    expect(within(load()).getByRole('button', { name: againName('Recipient P') })).toBeEnabled();
    expect(screen.getByRole('link', { name: 'Review and save this run' })).toHaveAttribute(
      'href',
      `/delivery-runs/new?date=${todayText()}&hub=${PLANNING_HUB_ID}`,
    );
  });

  // Break caught: a pool row drawn as a card that says nothing of the change that the table row says.
  it('is flagged on the card of its row in a narrow room', async () => {
    narrowRoom();
    await chosenThenChanged(SPLIT);

    expect(
      await within(load()).findByText('A parcel of this visit moved to another visit.'),
    ).toBeVisible();
    const card = screen
      .getByRole('checkbox', { name: 'Choose the visit of Recipient P' })
      .closest('[data-row-id]');
    expect(card).not.toBeNull();
    expect(
      within(card as HTMLElement).getByText('A parcel of this visit moved to another visit.'),
    ).toBeVisible();
  });
});

describe('a number typed into the words of a parcel', () => {
  const SLASHES = 'Ama 024/412/3456';
  const SPACES = 'Kofi 024    412   3456';
  const FULL_NUMBER = /024\/412\/3456|024 {2,}412 {2,}3456|0244123456|4123456/;
  const typed = [
    poolItem({
      letter: 'x',
      zone: OSU,
      name: SLASHES,
      address: 'House 12, 024    412   3456 Oxford Street',
      landmark: 'Opposite the mosque, 024/412/3456',
    }),
    poolItem({ letter: 'y', zone: OSU, name: SPACES, address: 'Plot 4 Block 7, Spintex Road' }),
  ];

  // Break caught (B9-07): a number typed into a name or an address read off the list, the load, the label of a control, the search results or the held parcels because only the number of the card was taken out.
  it('is masked on the pool list, in the chosen load, in every label built from a name, in the search results and in the held parcels', async () => {
    const view = open({
      'GET /ready-pool': () => json(200, poolPage(typed)),
      'GET /held-parcels': () =>
        json(200, {
          items: [
            {
              order_id: orderId('h'),
              order_code: 'ACC-OR-HHH222',
              hub_id: '5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d',
              recipient_name: 'Held 024/412/3456',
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
      'POST /ops/lookup': () =>
        json(200, {
          items: [
            {
              kind: 'RECIPIENT_CONFIRMATION',
              id: orderId('x'),
              code: 'ACC-OR-XXX222',
              title: SLASHES,
              state: 'AWAITING_ATTEMPT',
              phone_hint: '+233******456',
              service_date: todayText(),
            },
            {
              kind: 'RECIPIENT_CONFIRMATION',
              id: orderId('y'),
              code: null,
              title: SPACES,
              state: 'AWAITING_ATTEMPT',
              service_date: todayText(),
            },
          ],
        }),
      'POST /delivery-runs': () =>
        json(201, createdRun([orderId('x'), orderId('y')], 'n', todayText())),
    });

    // The pool list: the label of each box is built from the name, and the rows are drawn once the pool is read.
    expect(
      await screen.findByRole('checkbox', { name: 'Choose the visit of Ama *******456' }),
    ).toBeVisible();
    const table = poolTable();
    expect(within(table).getByText('Ama *******456')).toBeVisible();
    expect(within(table).getByText('Kofi *******456')).toBeVisible();
    expect(within(table).getByText('House 12, *******456 Oxford Street')).toBeVisible();
    // What is not a number is as it was: an ordinary address and an order's code.
    expect(within(table).getByText('Plot 4 Block 7, Spintex Road')).toBeVisible();
    expect(within(table).getByText('ACC-OR-XXX222')).toBeVisible();
    // The label of the box is built from the name.
    await choose(view, 'Ama *******456');
    await choose(view, 'Kofi *******456');

    // The chosen load, and every label that is built from a name.
    const chosen = load();
    expect(within(chosen).getByRole('heading', { name: '1. Ama *******456' })).toBeVisible();
    expect(
      within(chosen).getByRole('list', { name: 'Parcels of the visit of Ama *******456' }),
    ).toBeVisible();
    expect(
      within(chosen).getByRole('button', { name: 'Move the visit of Kofi *******456 earlier' }),
    ).toBeVisible();
    expect(
      within(chosen).getByRole('button', {
        name: 'Take the visit of Ama *******456 out of the run',
      }),
    ).toBeVisible();
    expect(within(chosen).getByText('House 12, *******456 Oxford Street, Osu')).toBeVisible();
    expect(within(chosen).getByText('Plot 4 Block 7, Spintex Road, Osu')).toBeVisible();

    // The search results.
    await view.user.type(screen.getByRole('searchbox', { name: /Search the pool/ }), 'Ama{Enter}');
    const results = await screen.findByRole('list', { name: 'Search results' });
    expect(await within(results).findByText(/Ama \*{7}456/)).toBeVisible();
    expect(
      within(results).getByRole('button', { name: 'Choose the visit of ACC-OR-XXX222' }),
    ).toBeVisible();
    expect(
      within(results).getByRole('button', { name: 'Choose the visit of Kofi *******456' }),
    ).toBeVisible();

    // The held parcels.
    const held = await screen.findByRole('list', { name: /Held parcels/ });
    expect(within(held).getByText(/Held \*{7}456/)).toBeVisible();

    // The number is nowhere, in a text or in an attribute.
    expect(document.body.innerHTML).not.toMatch(FULL_NUMBER);

    // The masking changes what is shown and never what is sent.
    await view.user.click(saveButton());
    await waitFor(() => {
      expect(saves()).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      order_ids: [orderId('x'), orderId('y')],
      service_date: todayText(),
      reviewed: reviewedOf(['x', 'y']),
    });
    expect(JSON.stringify(await bodyOf())).not.toMatch(FULL_NUMBER);
  });
});

/**
 * The pool as the server pages it for the unfiltered question, one read after another (the last is given again), and **a fixed answer for each zone the read is narrowed to**: what an officer who narrows
 * the pool to another zone, and comes back, is told.
 */
function poolsByZone(
  reads: readonly (readonly unknown[])[],
  narrowed: Readonly<Record<string, readonly unknown[]>>,
) {
  let calls = 0;
  return (request: Request): Response => {
    const zone = new URL(request.url).searchParams.get('zone');
    const fixed = zone === null ? undefined : narrowed[zone];
    if (fixed !== undefined) return json(200, poolPage(fixed));
    const read = reads[Math.min(calls, reads.length - 1)] ?? [];
    calls += 1;
    return json(200, poolPage(read));
  };
}

/**
 * **A parcel corrected after its visit was chosen (Batch 11, finding 05).** The server's key of a visit is the lowest order of its parcels, so a visit of one parcel keeps its key and its size whatever is
 * corrected of the parcel: from the office to the home, to another zone, to another landmark. The pool says the facts a run is planned on beside the key, and a visit chosen is told as changed when they are
 * not the facts it was chosen with, **whatever its key and its size say**. What the officer was told stays told until they choose the visit again as it is now, or the pool says it is as they chose it, and a
 * read that does not speak of the visit (another zone, a page not read yet) neither says nor unsays anything of it.
 */
describe('a parcel corrected after its visit was chosen', () => {
  const OFFICE = poolItem({ letter: 'a', zone: OSU, address: 'Office 4, Ring Road Central' });
  const HOME = poolItem({ letter: 'a', zone: OSU, address: 'House 12, Palm Street' });
  const ADDRESS_TOLD =
    /The address of ACC-OR-AAA222 changed: it was “Office 4, Ring Road Central”, it is “House 12, Palm Street” now\./;
  const CHANGED = /A visit you chose has changed since you chose it/;
  const headings = () =>
    within(load())
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent);

  // Break caught (finding 05): a visit of one parcel whose address was corrected after it was chosen, read as the visit it was because its key and its size are the same, and saved with the old address in the
  // officer's view; the server rechecks eligibility and cannot know which address the officer reviewed.
  it('is flagged when its address was corrected though its key and its size are the same, with the old address beside the new one, and neither way of saving goes through', async () => {
    const view = open({ 'GET /ready-pool': pools([OFFICE, D], [HOME, D]) });
    await choose(view, 'Recipient A');
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    await refresh(view);

    expect(await within(load()).findByText(ADDRESS_TOLD)).toBeVisible();
    // The row of the pool says it where it is drawn, and the parcel says which one it is.
    expect(within(poolTable()).getByText(ADDRESS_TOLD)).toBeVisible();
    expect(
      within(load()).getByText(
        'Changed since you chose it: the address. It is shown here as you chose it.',
      ),
    ).toBeVisible();
    expect(within(load()).getByText('Office 4, Ring Road Central, Osu')).toBeVisible();
    // Both ways to save are shut: the button, and the form's own submit (Enter in a field, a button that was forced).
    expect(saveButton()).toBeDisabled();
    // The words that hold the save back name the visit and say what changed of it, beside the button and again when the save is tried.
    const NAMED =
      /the visit of Recipient A\. The address of ACC-OR-AAA222 changed: it was “Office 4, Ring Road Central”, it is “House 12, Palm Street” now\. Choose it again as it is now, or take it out of the run, then save\./;
    expect(screen.getByText(CHANGED)).toHaveTextContent(NAMED);
    submitForm();
    expect(await alertSaying(CHANGED)).toHaveTextContent(NAMED);
    expect(within(load()).getByRole('button', { name: againName('Recipient A') })).toHaveFocus();
    expect(saves()).toHaveLength(0);
  });

  // Break caught (finding 05): a parcel that went to another zone, with the same address text, key and size, read as the parcel that was chosen.
  it('is flagged when its zone changed though its address, its key and its size are the same', async () => {
    const before = poolItem({ letter: 'a', zone: OSU, address: 'A Demo Street' });
    const after = poolItem({ letter: 'a', zone: LABONE, address: 'A Demo Street' });
    const view = open({ 'GET /ready-pool': pools([before, D], [after, D]) });
    await choose(view, 'Recipient A');
    await refresh(view);

    expect(
      await within(load()).findByText(
        'The zone of ACC-OR-AAA222 changed: it was Osu, it is Labone now.',
      ),
    ).toBeVisible();
    expect(within(load()).queryByText(/The address of/)).toBeNull();
    expect(saveButton()).toBeDisabled();
    submitForm();
    await alertSaying(CHANGED);
    expect(saves()).toHaveLength(0);
  });

  // Break caught (finding 05): a known split whose warning goes when the evidence is replaced by an unrelated filtered result (the read of another zone), so that the save opens on a visit the officer was told had
  // changed; and a warning that is not there when the officer comes back to the draft.
  it('stays told when the read is replaced by an unrelated filtered one, shuts both ways of saving there, and is still told when the officer comes back', async () => {
    const view = open({
      'GET /ready-pool': poolsByZone(
        [
          [P, Q, F],
          [...SPLIT, F],
        ],
        { [ZONE_LABONE]: [F] },
      ),
    });
    await choose(view, 'Recipient P');
    await refresh(view);
    await within(load()).findByText('A parcel of this visit moved to another visit.');

    // An unrelated read: the pool of another zone, which does not speak of the visit.
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'Labone');
    await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient F' });
    expect(screen.queryByRole('checkbox', { name: 'Choose the visit of Recipient P' })).toBeNull();
    expect(
      await within(load()).findByText('A parcel of this visit moved to another visit.'),
    ).toBeVisible();
    expect(
      within(load()).getByText('This visit now has 1 parcel, you chose it with 2.'),
    ).toBeVisible();
    // It cannot be chosen again from a read that does not show it, and the officer is told why and what to do.
    expect(within(load()).queryByRole('button', { name: againName('Recipient P') })).toBeNull();
    expect(
      within(load()).getByText(
        'This visit is not in what is shown now, so it cannot be chosen again from here. Show every zone and every place to see it, or take it out of the run.',
      ),
    ).toBeVisible();
    expect(saveButton()).toBeDisabled();
    submitForm();
    await alertSaying(CHANGED);
    expect(saves()).toHaveLength(0);

    // The officer comes back to the pool of every zone: the visit is as the pool said it was, and it can be chosen again.
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'All zones');
    await within(load()).findByRole('button', { name: againName('Recipient P') });
    expect(
      within(load()).getByText('A parcel of this visit moved to another visit.'),
    ).toBeVisible();
    expect(saveButton()).toBeDisabled();
    await view.user.click(within(load()).getByRole('button', { name: againName('Recipient P') }));
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
  });

  // Break caught (finding 05): a visit corrected and then a read that did not list its parcel (the first page of a pool whose second page has not been read) taken for a read that found it as it was chosen.
  it('stays told when a later read has not reached the parcel (a page not read)', async () => {
    const view = open({
      'GET /ready-pool': (() => {
        let calls = 0;
        return () => {
          calls += 1;
          if (calls === 1) return json(200, poolPage([OFFICE, D]));
          if (calls === 2) return json(200, poolPage([HOME, D]));
          return json(200, poolPage([D], 'second'));
        };
      })(),
    });
    await choose(view, 'Recipient A');
    await refresh(view);
    await within(load()).findByText(ADDRESS_TOLD);

    await refresh(view);
    await waitFor(() => {
      expect(
        screen.queryByRole('checkbox', { name: 'Choose the visit of Recipient A' }),
      ).toBeNull();
    });

    expect(within(load()).getByText(ADDRESS_TOLD)).toBeVisible();
    expect(saveButton()).toBeDisabled();
    submitForm();
    await alertSaying(CHANGED);
    expect(saves()).toHaveLength(0);
  });

  // Break caught: a flag that nothing can lift, so that a parcel corrected and then put back (or corrected by mistake) could never be saved; the pool is the one that says the parcel is as it was chosen.
  it('is told no more when a read of the visit says it is as the officer chose it again', async () => {
    const view = open({ 'GET /ready-pool': pools([OFFICE, D], [HOME, D], [OFFICE, D]) });
    await choose(view, 'Recipient A');
    await refresh(view);
    await within(load()).findByText(ADDRESS_TOLD);
    expect(saveButton()).toBeDisabled();

    await refresh(view);

    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
    expect(screen.queryByText(/The address of/)).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  // Break caught (finding 05): a visit chosen again that keeps the address it was chosen with, or that moves, loses or changes a visit the officer did not touch (their place, their order, the reason they wrote).
  it('is chosen again as it is now: the new address is the one that is saved with and shown, and the visits that did not change stay as they were', async () => {
    const view = open({
      'GET /ready-pool': pools([OFFICE, D, E], [HOME, D, E]),
      'POST /delivery-runs': () =>
        json(201, createdRun([orderId('a'), orderId('d')], 'n', todayText())),
    });
    await choose(view, 'Recipient A');
    await choose(view, 'Recipient D');
    await view.user.click(
      screen.getByRole('button', { name: 'Move the visit of Recipient D earlier' }),
    );
    expect(headings()).toEqual(['1. Recipient D', '2. Recipient A']);
    await refresh(view);
    await within(load()).findByText(ADDRESS_TOLD);
    // Only the visit that changed is told (in the load, in the pool and in the words that hold the save back), and the other is as it was.
    expect(within(load()).getAllByText(ADDRESS_TOLD)).toHaveLength(1);
    expect(within(poolTable()).getAllByText(ADDRESS_TOLD)).toHaveLength(1);
    expect(screen.getAllByText(/The address of/)).toHaveLength(3);
    expect(screen.getByText(/A visit you chose has changed since you chose it/)).toBeVisible();

    await view.user.click(within(load()).getByRole('button', { name: againName('Recipient A') }));

    expect(await chosenText('2 visits and 2 parcels chosen (proposed, not saved)')).toBeVisible();
    expect(screen.queryByText(/The address of/)).toBeNull();
    expect(within(load()).getByText('House 12, Palm Street, Osu')).toBeVisible();
    expect(within(load()).queryByText('Office 4, Ring Road Central, Osu')).toBeNull();
    expect(headings()).toEqual(['1. Recipient D', '2. Recipient A']);
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
    await view.user.click(saveButton());
    await waitFor(() => {
      expect(saves()).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      order_ids: [orderId('d'), orderId('a')],
      service_date: todayText(),
      reviewed: reviewedOf(['d', 'a']),
    });
  });
});

/**
 * **The pool's day, hub and draft arrive with the builder's first render** (SLICE-002, Batch 12, finding F). The day and the hub the officer named in the pool were the pool page's own state: the link to the
 * builder carried neither, so the builder opened on today and the officer chose the day again before the draft they had made was in front of them. The link names both, and the builder is drawn on them from
 * its first render.
 */
describe('the pool’s day and hub on the way to the builder', () => {
  const DAY = dayInDays(3);

  // Break caught (the first contact with the real API, 20 December 2026): a builder that opened on today, and an empty one, until the day was chosen again.
  it('are on the builder’s first drawing with the visits already chosen, before its own pool has been read, and the run is saved for that day', async () => {
    let held = false;
    let answerHeld: (response: Response) => void = () => undefined;
    const waiting = new Promise<Response>((resolve) => {
      answerHeld = resolve;
    });
    const world = openPlanning('/ready-pool', {
      hubs: PLANNING_HUBS,
      handlers: {
        'GET /ready-pool': () => (held ? waiting : json(200, poolPage([A, D, E]))),
        'POST /delivery-runs': () => json(201, createdRun([orderId('a')], 'n', DAY)),
      },
    });
    api = world.api;
    const view = world.view;
    // The officer plans another day for the second hub, and chooses a visit.
    await view.user.selectOptions(
      await screen.findByRole('combobox', { name: /Hub of the run/ }),
      'Kumasi Hub',
    );
    const field = within(screen.getByRole('group', { name: /Service date/ })).getByRole('textbox');
    await view.user.clear(field);
    await view.user.type(field, digitsOfDay(DAY));
    await choose(view, 'Recipient A');
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();

    // The builder's own read is held: what is on the screen now is what the first render drew.
    held = true;
    const asked = api.requests.length;
    await view.user.click(screen.getByRole('link', { name: 'Review and save this run' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Build a delivery run' }),
    ).toBeVisible();

    expect(
      within(screen.getByRole('group', { name: /Service date/ })).getByRole('textbox'),
    ).toHaveValue(`${DAY.slice(8)}/${DAY.slice(5, 7)}/${DAY.slice(0, 4)}`);
    expect(screen.getByRole('combobox', { name: /Hub of the run/ })).toHaveValue(OTHER_HUB_ID);
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    expect(within(load()).getByRole('button', { name: outName('Recipient A') })).toBeEnabled();
    // Nothing was read for today or for the other hub on the way: every read of the builder is of the day and the hub it was sent for.
    const builderReads = api.requests
      .slice(asked)
      .filter((request) => new URL(request.url).pathname === '/api/v1/ready-pool')
      .map((request) => new URL(request.url).searchParams);
    expect(builderReads.length).toBeGreaterThan(0);
    for (const read of builderReads) {
      expect(read.get('service_date')).toBe(DAY);
      expect(read.get('hub_id')).toBe(OTHER_HUB_ID);
    }

    // The read answers, and the run is saved for the day the pool was read for.
    answerHeld(json(200, poolPage([A, D, E])));
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
    await view.user.click(saveButton());
    await waitFor(() => {
      expect(saves()).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      order_ids: [orderId('a')],
      service_date: DAY,
      reviewed: reviewedOf(['a']),
    });
  });

  // Break caught: the draft chosen for one day shown on the builder of another, or lost, when the way back to the pool forgets the day.
  it('go back with the officer: the way back to the pool names them, and the pool opens on them with the draft', async () => {
    const world = openPlanning(`/delivery-runs/new?date=${DAY}&hub=${PLANNING_HUB_ID}`, {
      handlers: { 'GET /ready-pool': () => json(200, poolPage([A, D, E])) },
    });
    api = world.api;
    const view = world.view;
    await choose(view, 'Recipient A');
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();

    await view.user.click(await screen.findByRole('link', { name: 'Back to the ready pool' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Ready pool' })).toBeVisible();

    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    expect(view.router.state.location.pathname).toBe('/ready-pool');
    expect(view.router.state.location.search).toBe(`?date=${DAY}&hub=${PLANNING_HUB_ID}`);
    const reads = api.requests
      .filter((request) => new URL(request.url).pathname === '/api/v1/ready-pool')
      .map((request) => new URL(request.url).searchParams.get('service_date'));
    expect(new Set(reads)).toEqual(new Set([DAY]));
  });
});

/**
 * **A selection that went stale is reconciled at the save** (SLICE-002, Batch 12, finding F; the review of Batch 11, F1). The page sends, with the orders, **the revision the pool gave each parcel when the
 * officer chose it** (`reviewed`), never the latest read's, and the API refuses the whole save when any of them is no longer the parcel's own (`409 STATE_CONFLICT`, rule `parcel_changed`, each parcel at its
 * place in `order_ids`). The page then says nothing was saved, reads the pool again, marks exactly the visits the API named, keeps everything else (the other visits, their order, the reason) and saves nothing
 * until the officer has looked and chosen them again. It never compares a revision: the page cannot tell what a number corrected on a parcel looks like, and the API can.
 */
describe('a parcel changed after the officer chose it', () => {
  const LATER = (letter: string) => `revision-of-${letter}-later`;
  const A_ = 'Recipient A';
  const D_ = 'Recipient D';
  const E_ = 'Recipient E';

  /** The pool as the API has it now: each parcel with the revision it has now, which a test moves to say another officer changed the parcel. */
  const world = () => {
    const now: Record<string, string> = {
      a: 'revision-of-a',
      d: 'revision-of-d',
      e: 'revision-of-e',
    };
    const pool = () =>
      json(
        200,
        poolPage(
          ['a', 'd', 'e'].map((letter) =>
            poolItem({ letter, zone: OSU, revision: now[letter] ?? 'none' }),
          ),
        ),
      );
    /** The API's judgement of a stale selection as the contract states it: every order of the request against its revision now, the whole save refused for the ones that differ. */
    const judge = async (request: Request): Promise<Response> => {
      const body = (await request.clone().json()) as {
        order_ids: string[];
        reviewed?: { order_id: string; revision: string }[];
      };
      const changed = body.order_ids.flatMap((id, position) => {
        const letter = ['a', 'd', 'e'].find((each) => orderId(each) === id) ?? '';
        const sent = body.reviewed?.find((entry) => entry.order_id === id)?.revision;
        return sent === now[letter] ? [] : [position];
      });
      if (changed.length === 0) return json(201, createdRun(body.order_ids, 'n', todayText()));
      return errorResponse(409, 'STATE_CONFLICT', {
        rule: 'parcel_changed',
        violations: changed.map((position) => ({
          in: 'body',
          pointer: `/order_ids/${String(position)}`,
          rule: 'parcel_changed',
          code: 'STATE_CONFLICT',
        })),
      });
    };
    return { now, pool, judge };
  };
  const poolReads = () =>
    api.requests.filter(
      (request) =>
        request.method === 'GET' && new URL(request.url).pathname.endsWith('/ready-pool'),
    ).length;

  // Break caught: the latest read's revision sent for a parcel chosen on an earlier one (the API could never refuse a change the officer did not see), a refusal that saves something or drops the choice,
  // the page flagging a visit the API did not name, or a save that goes again without the officer choosing the changed visits again.
  it('is sent as it was chosen, refused as nothing saved, marked on exactly the visits the API named, and saved once they are chosen again', async () => {
    const { now, pool, judge } = world();
    const view = open({ 'GET /ready-pool': pool, 'POST /delivery-runs': judge });
    await choose(view, A_);
    await choose(view, D_);
    await choose(view, E_);
    expect(await chosenText('3 visits and 3 parcels chosen (proposed, not saved)')).toBeVisible();
    // Another officer corrects Recipient A's number and Recipient E's: the pool says the same words of them, with revisions of their own now.
    now.a = LATER('a');
    now.e = LATER('e');
    await refresh(view);
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
    // The page does not compare a revision: it flags nothing that it cannot see.
    expect(screen.queryByText(/changed after you chose it/)).toBeNull();

    const read = poolReads();
    await view.user.click(saveButton());
    await alertSaying(/A parcel changed after you chose it, so the run was not saved/);

    // The save said what the officer chose it with, and the refusal changed nothing of the choice.
    expect(saves()).toHaveLength(1);
    expect(await bodyOf()).toEqual({
      order_ids: [orderId('a'), orderId('d'), orderId('e')],
      service_date: todayText(),
      reviewed: reviewedOf(['a', 'd', 'e']),
    });
    // The pool was read again, and nothing was sent again by itself.
    await waitFor(() => {
      expect(poolReads()).toBeGreaterThan(read);
    });
    // Exactly the visits the API named are marked, with the way forward; the other is as it was.
    expect(await within(load()).findByRole('button', { name: againName(A_) })).toBeEnabled();
    expect(within(load()).getByRole('button', { name: againName(E_) })).toBeEnabled();
    expect(within(load()).queryByRole('button', { name: againName(D_) })).toBeNull();
    expect(
      within(load()).getAllByText('A parcel of this visit changed after you chose it.'),
    ).toHaveLength(2);
    expect(within(load()).getByRole('button', { name: outName(D_) })).toBeEnabled();
    expect(saveButton()).toBeDisabled();
    expect(await chosenText('3 visits and 3 parcels chosen (proposed, not saved)')).toBeVisible();
    expect(saves()).toHaveLength(1);

    // The officer chooses them again as they are now: each takes the revision of that moment, and the visit that did not change keeps the one it was chosen with.
    await view.user.click(within(load()).getByRole('button', { name: againName(A_) }));
    expect(saveButton()).toBeDisabled();
    await view.user.click(within(load()).getByRole('button', { name: againName(E_) }));
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
    expect(screen.queryByText('A parcel of this visit changed after you chose it.')).toBeNull();
    await view.user.click(saveButton());
    await waitFor(() => {
      expect(saves()).toHaveLength(2);
    });
    expect(await bodyOf()).toEqual({
      order_ids: [orderId('a'), orderId('d'), orderId('e')],
      service_date: todayText(),
      reviewed: [
        { order_id: orderId('a'), revision: LATER('a') },
        { order_id: orderId('d'), revision: 'revision-of-d' },
        { order_id: orderId('e'), revision: LATER('e') },
      ],
    });
    // Another list of revisions is another command: it goes under a key of its own.
    expect(saves()[1]?.headers.get('Idempotency-Key')).not.toBe(
      saves()[0]?.headers.get('Idempotency-Key'),
    );
    expect(await screen.findByText('A saved run’s page')).toBeVisible();
  });

  // Break caught: a visit the API named taken out of the choice, or the reason and the order of the others lost, because the save was refused.
  it('keeps the officer’s order and reason, and the other visits, while the changed one waits to be chosen again', async () => {
    const { now, pool, judge } = world();
    const view = open({ 'GET /ready-pool': pool, 'POST /delivery-runs': judge });
    await choose(view, A_);
    await choose(view, D_);
    await view.user.click(screen.getByRole('button', { name: `Move the visit of ${D_} earlier` }));
    now.d = LATER('d');
    await view.user.click(saveButton());
    await alertSaying(/A parcel changed after you chose it, so the run was not saved/);

    const headings = () =>
      within(load())
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent);
    expect(headings()).toEqual([`1. ${D_}`, `2. ${A_}`]);
    expect(await within(load()).findByRole('button', { name: againName(D_) })).toBeEnabled();
    expect(within(load()).queryByRole('button', { name: againName(A_) })).toBeNull();
    // The visit chosen again takes the place of the held one, and nothing else moves.
    await view.user.click(within(load()).getByRole('button', { name: againName(D_) }));
    expect(headings()).toEqual([`1. ${D_}`, `2. ${A_}`]);
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });
  });

  // Break caught: a lost answer sent again with the revisions of a later read or under a new key, so that one choice could make two runs.
  it('sends a save whose answer was lost again under the same key and the same revisions, and the revisions are those it was chosen with', async () => {
    const { now, pool } = world();
    let calls = 0;
    const view = open({
      'GET /ready-pool': pool,
      'POST /delivery-runs': () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(json(201, createdRun([orderId('a')], 'n', todayText())));
      },
    });
    await choose(view, A_);
    // The pool moves while the officer waits: a retry is the same command, whatever the pool says now.
    now.a = LATER('a');
    await view.user.click(saveButton());
    await alertSaying(/We could not confirm whether this was done/);
    await refresh(view);
    await view.user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(saves()).toHaveLength(2);
    });
    expect(saves()[0]?.headers.get('Idempotency-Key')).toBe(
      saves()[1]?.headers.get('Idempotency-Key'),
    );
    expect(await bodyOf(0)).toEqual(await bodyOf(1));
    expect(await bodyOf(1)).toMatchObject({ reviewed: reviewedOf(['a']) });
  });
});
