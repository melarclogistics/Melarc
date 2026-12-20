import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  errorResponse,
  installFakeApi,
  json,
  type FakeApi,
  type Handler,
} from '../../../../test-support/fake-api';
import { orderId, poolItem, poolPage, reviewedOf } from '../../../../test-support/planning-fixture';
import { renderApp } from '../../../../test-support/render-app';
import {
  editAnswerOf,
  runApi,
  RUN_ID,
  runFixture,
  stopFixture,
} from '../../../../test-support/run-fixture';
import { etag } from '../../../../test-support/staff-api';

/**
 * Adding parcels to a draft that was saved (`addDeliveryStops`; SLICE-002, Batch 12, finding F; the review of Batch 11, F1): **the same reconciliation of a stale selection as the builder's**. The dialog sends,
 * with the orders, the revision the pool gave each parcel when the officer ticked it (never the latest read's), and when the API refuses the whole addition because a parcel changed (`parcel_changed`, each
 * parcel at its place in `order_ids`) it says nothing was added, reads the pool again, marks exactly the parcels the API named (they are no longer chosen), keeps the other choices, and sends nothing
 * until the officer has looked and ticked the marked ones again.
 */
const PATH = `/delivery-runs/${RUN_ID}`;
const ADD = `POST ${PATH}/add-stops`;
const PLANNER = ['dispatch.read', 'dispatch.run.create', 'settings.reason.read'];
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LATER = (letter: string) => `revision-of-${letter}-later`;
const REFUSED =
  'A parcel changed after you chose it, so nothing was added. The parcels that changed are marked: look at them, then choose them again.';

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

/** What the API has of two parcels of the pool now: each with the revision it has now, which a test moves to say that another officer changed the parcel. */
function open(
  handlers: Record<string, Handler> = {},
  options: { readonly oneVisit?: boolean; readonly afterTheFirstAnswer?: () => void } = {},
) {
  const now: Record<string, string> = { p: 'revision-of-p', q: 'revision-of-q' };
  const pool = () =>
    json(
      200,
      poolPage(
        ['p', 'q'].map((letter) =>
          poolItem({
            letter,
            // One visit of two parcels, or two visits of one.
            ...(options.oneVisit === true ? { visit: 'p', visitSize: 2 } : {}),
            name: `Recipient ${options.oneVisit === true ? 'P' : letter.toUpperCase()}`,
            revision: now[letter] ?? '',
          }),
        ),
      ),
    );
  /** The API's judgement as the contract states it: each order of the request against its revision now, the whole addition refused for the ones that differ. */
  let answered = false;
  const judge = async (request: Request): Promise<Response> => {
    const first = !answered;
    answered = true;
    const body = (await request.clone().json()) as {
      order_ids: string[];
      reviewed?: { order_id: string; revision: string }[];
    };
    const changed = body.order_ids.flatMap((id, position) => {
      const letter = ['p', 'q'].find((each) => orderId(each) === id) ?? '';
      const sent = body.reviewed?.find((entry) => entry.order_id === id)?.revision;
      return sent === now[letter] ? [] : [position];
    });
    // Another officer changes a parcel just after the first answer: what the next read of the pool shows, and the officer has not seen.
    if (first) options.afterTheFirstAnswer?.();
    if (changed.length === 0) {
      return json(
        200,
        editAnswerOf(runFixture({ stops: [stopFixture('a'), stopFixture('b')] })),
        etag('v2'),
      );
    }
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
  api = installFakeApi(
    runApi(PLANNER, () => json(200, runFixture(), etag('v1')), {
      'GET /ready-pool': pool,
      [ADD]: judge,
      ...handlers,
    }),
  );
  return { view: renderApp(PATH), now };
}

const adds = () =>
  api.requests.filter(
    (request) => request.method === 'POST' && new URL(request.url).pathname.endsWith('/add-stops'),
  );
const poolReads = () =>
  api.requests.filter(
    (request) => request.method === 'GET' && new URL(request.url).pathname.endsWith('/ready-pool'),
  ).length;
const box = (letter: string) =>
  screen.findByRole('checkbox', {
    name: new RegExp(`ACC-OR-${letter.toUpperCase()}{3}222 · `),
  });
async function openTheDialog(user: ReturnType<typeof renderApp>['user']) {
  await user.click(await screen.findByRole('button', { name: 'Add parcels' }));
  return screen.findByRole('alertdialog', { name: 'Add parcels to this run?' });
}
const confirm = (dialog: HTMLElement) =>
  within(dialog).getByRole('button', { name: 'Add the parcels' });

describe('adding parcels to a saved draft: the revision of each parcel as it was chosen', () => {
  // Break caught: an addition that names the orders and nothing of what the officer reviewed, or the revision of a later read, so that a change the officer never saw could not be refused.
  it('sends each parcel with the revision the pool gave it when it was ticked, in the order of the list, under a key and the run’s version', async () => {
    const { view, now } = open();
    const dialog = await openTheDialog(view.user);
    await view.user.click(await box('q'));
    await view.user.click(await box('p'));
    // The pool is read again before the officer confirms (a later read in which another officer has changed Recipient Q): what is sent is what was ticked.
    now.q = LATER('q');
    await view.user.click(confirm(dialog));

    await waitFor(() => {
      expect(adds()).toHaveLength(1);
    });
    const request = adds()[0];
    expect(await request?.clone().json()).toEqual({
      order_ids: [orderId('q'), orderId('p')],
      reviewed: reviewedOf(['q', 'p']),
    });
    expect(request?.headers.get('If-Match')).toBe('"v1"');
    expect(request?.headers.get('Idempotency-Key')).toMatch(KEY);
  });
});

describe('adding parcels to a saved draft: a parcel changed after it was chosen', () => {
  // Break caught: a refused addition that adds something, drops the officer's other choices, leaves the changed parcel chosen as it was, or sends again by itself.
  it('is refused as nothing added, the pool is read again, only the parcel named is unticked and marked, and the rest is kept until it is chosen again', async () => {
    const { view, now } = open();
    const dialog = await openTheDialog(view.user);
    await view.user.click(await box('p'));
    await view.user.click(await box('q'));
    now.p = LATER('p');
    const reads = poolReads();
    await view.user.click(confirm(dialog));

    expect(await within(dialog).findByText(REFUSED)).toBeVisible();
    expect(adds()).toHaveLength(1);
    expect(await adds()[0]?.clone().json()).toEqual({
      order_ids: [orderId('p'), orderId('q')],
      reviewed: reviewedOf(['p', 'q']),
    });
    // The pool was read again, nothing was sent again by itself, and the parcel the API named is the only one that is no longer chosen.
    await waitFor(() => {
      expect(poolReads()).toBeGreaterThan(reads);
    });
    expect(await box('p')).not.toBeChecked();
    expect(await box('q')).toBeChecked();
    expect(within(dialog).getAllByText(/Changed since you chose it/)).toHaveLength(1);
    expect(adds()).toHaveLength(1);

    // The way on is to look at the record again, then to choose the parcel again: it takes the revision of that moment, and the other parcel keeps the one it was chosen with.
    await view.user.click(within(dialog).getByRole('button', { name: 'Reload the record' }));
    await view.user.click(await box('p'));
    expect(within(dialog).queryByText(/Changed since you chose it/)).toBeNull();
    await view.user.click(confirm(dialog));
    await waitFor(() => {
      expect(adds()).toHaveLength(2);
    });
    expect(await adds()[1]?.clone().json()).toEqual({
      order_ids: [orderId('q'), orderId('p')],
      reviewed: [
        { order_id: orderId('q'), revision: 'revision-of-q' },
        { order_id: orderId('p'), revision: LATER('p') },
      ],
    });
    expect(adds()[1]?.headers.get('Idempotency-Key')).not.toBe(
      adds()[0]?.headers.get('Idempotency-Key'),
    );
    expect(await screen.findByText('The parcels are added.')).toBeVisible();
  });

  // Break caught: a lost answer sent again with other revisions or under another key, so that one choice could add the parcels twice.
  it('sends an addition whose answer was lost again under the same key and the same revisions', async () => {
    let calls = 0;
    const { view, now } = open({
      [ADD]: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(
              json(
                200,
                editAnswerOf(runFixture({ stops: [stopFixture('a'), stopFixture('b')] })),
                etag('v2'),
              ),
            );
      },
    });
    const dialog = await openTheDialog(view.user);
    await view.user.click(await box('p'));
    now.p = LATER('p');
    await view.user.click(confirm(dialog));
    await within(dialog).findByText(/We could not confirm whether this was done/);
    await view.user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(adds()).toHaveLength(2);
    });
    expect(adds()[0]?.headers.get('Idempotency-Key')).toBe(
      adds()[1]?.headers.get('Idempotency-Key'),
    );
    expect(await adds()[1]?.clone().json()).toEqual({
      order_ids: [orderId('p')],
      reviewed: reviewedOf(['p']),
    });
  });
});

describe('adding parcels to a saved draft: a parcel chosen again keeps the others as they were chosen', () => {
  // Break caught: a parcel of the same visit that was already chosen taking the latest read's revision when another parcel of the visit is chosen again, so that a change the officer never saw would go through.
  it('takes the revision of the moment for the parcel chosen again and keeps the one it was chosen with for the parcel of its visit that stayed chosen', async () => {
    const { view, now } = open(
      {},
      {
        oneVisit: true,
        // Recipient Q's parcel changes after the API answered the first time: the pool read again shows it, and the officer has not looked at it.
        afterTheFirstAnswer: () => {
          now.q = LATER('q');
        },
      },
    );
    const dialog = await openTheDialog(view.user);
    now.p = LATER('p');
    // One visit of two parcels: choosing one chooses both, with the revisions the pool gave them.
    await view.user.click(await box('p'));
    expect(await box('q')).toBeChecked();
    await view.user.click(confirm(dialog));

    expect(await within(dialog).findByText(REFUSED)).toBeVisible();
    expect(await adds()[0]?.clone().json()).toEqual({
      order_ids: [orderId('p'), orderId('q')],
      reviewed: reviewedOf(['p', 'q']),
    });
    await view.user.click(within(dialog).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(within(dialog).getAllByText(/Changed since you chose it/)).toHaveLength(1);
    });
    await view.user.click(await box('p'));
    await view.user.click(confirm(dialog));

    // The parcel chosen again took the revision of the moment; the other kept the one it was chosen with, so that the change nobody looked at is refused too.
    await waitFor(() => {
      expect(adds()).toHaveLength(2);
    });
    expect(await adds()[1]?.clone().json()).toEqual({
      order_ids: [orderId('q'), orderId('p')],
      reviewed: [
        { order_id: orderId('q'), revision: 'revision-of-q' },
        { order_id: orderId('p'), revision: LATER('p') },
      ],
    });
    expect(await within(dialog).findByText(REFUSED)).toBeVisible();
  });
});
