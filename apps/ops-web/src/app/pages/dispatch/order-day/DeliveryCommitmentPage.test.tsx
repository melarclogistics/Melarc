import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  APPROVER_ID,
  ASKED_AT_INTAKE,
  COMMITMENT_ORDER,
  FULL_HISTORY,
  MOVED_ONCE,
  ONE_PROMISE,
  READ_KEYS,
  REVISE_KEYS,
  REVISE_WITH_LINKS,
  commitmentApi,
  commitmentList,
  ORDER_CODE_OF_THE_TESTS,
  orderRead,
  promise,
  promiseId,
  revisedAnswer,
  SIMILAR_ORDER,
  SIMILAR_ORDER_CODE,
} from '../../../../test-support/commitment-fixture';
import { installFakeApi, type FakeApi, type Handler } from '../../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../../test-support/interface-states';
import { narrowRoom, restoreRoom } from '../../../../test-support/narrow-room';
import { renderApp } from '../../../../test-support/render-app';
import { refusal } from '../../../../test-support/staff-api';

/**
 * `/orders/{id}/delivery-commitment` (`listDeliveryCommitments`; SLICE-002, E5, R8): the days an order has been promised for, **every promise kept, the replaced ones visible and never edited, the one in
 * force marked**, who asked and why told as a pair, and what the read does not give said and never worked out. It is a record page. The acts of the page (moving the day) are `MoveDaySection.test.tsx`; the
 * nine states of the whole are at the end of this file.
 */
const LIST = `GET /orders/${COMMITMENT_ORDER}/delivery-commitments`;
const ORDER = `GET /orders/${COMMITMENT_ORDER}`;
const REVISE = `POST /orders/${COMMITMENT_ORDER}/delivery-commitment`;
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
  restoreRoom();
});

function open(
  items: readonly unknown[] = MOVED_ONCE,
  keys: readonly string[] = READ_KEYS,
  handlers: Record<string, Handler> = {},
  path = `/orders/${COMMITMENT_ORDER}/delivery-commitment`,
) {
  api = installFakeApi(commitmentApi(keys, { [LIST]: () => commitmentList(items), ...handlers }));
  return renderApp(path);
}

const page = async (): Promise<void> => {
  await screen.findByRole('heading', { level: 1, name: 'The days promised' });
};
const history = () => screen.getByRole('list', { name: 'Every promise of the record' });
/** The steps of the history: the direct children of its list (the lines of each step are list items too, and are not steps). */
const entries = () => Array.from(history().children) as HTMLElement[];
const writes = () => api.requests.filter((request) => request.method !== 'GET');
/** The nth of a list that is known to have one: a test of a step that is not there fails by saying so, and not by a type assertion. */
const nth = <T,>(list: readonly T[], index: number): T => {
  const found = list[index];
  if (found === undefined)
    throw new Error(`There is no ${String(index)}th of ${String(list.length)}.`);
  return found;
};

describe('the days promised', () => {
  // Break caught: a history drawn newest first, or with only the promise in force, so that the replaced days (which make a missed promise provable) cannot be read.
  it('shows every promise oldest first, each with its place, the day Melarc promised, and nothing edited', async () => {
    open(FULL_HISTORY);
    await page();
    const items = entries();
    expect(items).toHaveLength(6);
    [
      '1st promise: Fri 18 Dec 2026',
      '2nd promise: Mon 21 Dec 2026',
      '3rd promise: Tue 22 Dec 2026',
      '4th promise: Wed 23 Dec 2026',
      '5th promise: Thu 24 Dec 2026',
      '6th promise: Mon 28 Dec 2026',
    ].forEach((title, index) => {
      expect(within(nth(items, index)).getByText(/ promise: /)).toHaveTextContent(title);
    });
    // The act on a promise is never on the history: nothing in it can be edited.
    expect(within(history()).queryByRole('button')).toBeNull();
    expect(within(history()).queryByRole('textbox')).toBeNull();
  });

  // Break caught: the promise in force not marked (the officer cannot tell which day Melarc stands by), or every promise marked, or the replaced ones marked as in force.
  it('marks the promise in force, and only it, and says when each earlier one was replaced', async () => {
    open(FULL_HISTORY);
    await page();
    const items = entries();
    expect(items.map((item) => item.getAttribute('aria-current'))).toEqual([
      null,
      null,
      null,
      null,
      null,
      'step',
    ]);
    expect(within(nth(items, 5)).getByText('In force')).toBeVisible();
    for (const item of items.slice(0, 5)) expect(within(item).queryByText('In force')).toBeNull();
    // A replaced promise says when it was replaced; the one in force says it was not.
    expect(within(nth(items, 0)).getByText('Replaced 16 Dec, 09:30.')).toBeVisible();
    expect(within(nth(items, 4)).getByText('Replaced 18 Dec, 18:00.')).toBeVisible();
    expect(within(nth(items, 5)).queryByText(/^Replaced/)).toBeNull();
    // Each says when it was recorded.
    expect(within(nth(items, 0)).getByText('Recorded 15 Dec, 10:00.')).toBeVisible();
    expect(within(nth(items, 5)).getByText('Recorded 18 Dec, 18:00.')).toBeVisible();
  });

  // Break caught: the standard service day, or the day asked for, lost from a promise, so that a move cannot be read against what ordinary service gave and what was asked.
  it('tells the standard service day of each promise and the day asked for where one was', async () => {
    open(MOVED_ONCE);
    await page();
    const first = nth(entries(), 0);
    const second = nth(entries(), 1);
    expect(within(first).getByText('Standard service day: Fri 18 Dec 2026.')).toBeVisible();
    expect(within(first).queryByText(/Asked for/)).toBeNull();
    expect(within(second).getByText('Standard service day: Fri 18 Dec 2026.')).toBeVisible();
    expect(within(second).getByText('Asked for: Mon 21 Dec 2026.')).toBeVisible();
    expect(document.body.textContent).not.toMatch(/Original day/);
  });

  // Break caught (B10-07, "Original day"): the day ordinary service gave told as the original day, or as the first promised one, for an order whose first promise is another day because a day was asked for at
  // intake (migration 0217 allows it): the standard day, the first promised day and the promise's own day are three facts, each with its own label, and distinct dates prove none is taken for another.
  it('tells the standard service day and the first promised day apart, where a day asked for at intake made them two', async () => {
    open(ASKED_AT_INTAKE);
    await page();
    const first = nth(entries(), 0);
    const second = nth(entries(), 1);
    expect(within(first).getByText('1st promise: Mon 21 Dec 2026')).toBeVisible();
    expect(within(first).getByText('Standard service day: Fri 18 Dec 2026.')).toBeVisible();
    // The first promise is the first promised day: its title says so, and it is not said twice there.
    expect(within(first).queryByText(/First promised day/)).toBeNull();
    expect(within(second).getByText('2nd promise: Tue 22 Dec 2026')).toBeVisible();
    expect(within(second).getByText('Standard service day: Fri 18 Dec 2026.')).toBeVisible();
    expect(within(second).getByText('First promised day: Mon 21 Dec 2026.')).toBeVisible();
    expect(within(second).getByText('Asked for: Tue 22 Dec 2026.')).toBeVisible();
    expect(
      screen.getByText(/Promised for Tue 22 Dec 2026\. First promised for Mon 21 Dec 2026\./),
    ).toBeVisible();
    expect(document.body.textContent).not.toMatch(/Original day/);
  });

  // Break caught: who asked and why told by one half, or a recipient's own request told as if Melarc had missed the day (which would charge a customer's choice to Melarc's record).
  it('tells who asked and why as a pair, in plain words', async () => {
    open(FULL_HISTORY);
    await page();
    const items = entries();
    const stories = [
      'The day it was promised at the start.',
      'The recipient asked for another day. A day moved at the recipient’s request is not a Melarc miss.',
      'The sender scheduled another day.',
      'The corridor’s schedule moved the day.',
      'Melarc could not keep the day.',
      'Nobody was reached, and the next day was queued by the system.',
    ];
    stories.forEach((story, index) => {
      expect(within(nth(items, index)).getByText(story)).toBeVisible();
    });
    // The words of an enumeration are never drawn as they are on the wire.
    expect(document.body.textContent).not.toMatch(
      /CUSTOMER_DEFERRED|CONTACT_UNSUCCESSFUL|MELARC_DELAY/,
    );
  });

  // Break caught: a later promise with no reason read as the first promise, which hides a day that moved for no recorded reason.
  it('says that no reason is recorded for a later promise that has none', async () => {
    open([
      promise({ superseded_at: '2026-12-16T09:30:00.000Z' }),
      promise({ sequence: 2, committed_date: '2026-12-21' }),
    ]);
    await page();
    expect(
      within(nth(entries(), 1)).getByText('No reason is recorded for this change.'),
    ).toBeVisible();
  });

  // Break caught: the identifier of the officer who approved drawn as if it named them ("an id is not a name").
  it('never draws the officer who approved a move, nor any identifier', async () => {
    open(FULL_HISTORY);
    await page();
    expect(document.body.innerHTML).not.toContain(APPROVER_ID);
    expect(document.body.innerHTML).not.toContain(promiseId(2));
    expect(document.body.textContent).not.toMatch(/approved by|officer who/i);
  });

  it('says where the order stands in one line: the day in force and, once moved, the first day', async () => {
    open(MOVED_ONCE);
    await page();
    expect(
      screen.getByText(/Promised for Mon 21 Dec 2026\. First promised for Fri 18 Dec 2026\./),
    ).toBeVisible();
  });

  it('says where the order stands for an order that was never moved', async () => {
    open(ONE_PROMISE);
    await page();
    expect(screen.getByText(/Promised for Fri 18 Dec 2026\./)).toBeVisible();
    expect(screen.queryByText(/First promised for/)).toBeNull();
    expect(entries()).toHaveLength(1);
  });
});

describe('what the read does not give', () => {
  // Break caught: a window, an extension or the Vendor's agreement drawn, or a remaining window worked out from the days on the page (no read gives one), so that an officer is told a figure the server never said.
  it('says plainly that the window, the extension and the Vendor’s agreement are not read here, and works none out', async () => {
    open(FULL_HISTORY);
    await page();
    expect(
      screen.getByText(
        'The window the hub allows for moving a day, any extension and the Vendor’s agreement are not read here. Where a day is refused for the window, the refusal says so.',
      ),
    ).toBeVisible();
    const text = document.body.textContent;
    expect(text).not.toMatch(
      /\bremaining\b|\bdays? left\b|\bwithin the window\b|\bin the window\b/i,
    );
    expect(text).not.toMatch(/\b\d+ days?\b/i);
    // The days between the first promise and the one in force are on the page: none of them is counted.
    expect(text).not.toMatch(/\b(14|7|10|13) days\b/);
  });

  it('offers no time of day anywhere: a day is all that is asked or promised', async () => {
    open(FULL_HISTORY, REVISE_KEYS);
    await page();
    expect(
      screen.getByText('Melarc offers no delivery time: a day is all that is asked or promised.'),
    ).toBeVisible();
    expect(document.querySelector('input[type="time"]')).toBeNull();
    expect(screen.queryByLabelText(/time/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(/\b\d{1,2}:\d{2}\s?(am|pm)\b/i);
  });
});

describe('the way back', () => {
  // Break caught: a link to a page the session may not open (the call or the order), or a page with no way back for one that may.
  it('links to the call and to the order only for a session that may open each', async () => {
    open(MOVED_ONCE, REVISE_WITH_LINKS, { [ORDER]: () => orderRead() });
    await page();
    expect(screen.getByRole('link', { name: 'Back to the call' })).toHaveAttribute(
      'href',
      `/pre-dispatch-confirmation/${COMMITMENT_ORDER}`,
    );
    expect(screen.getByRole('link', { name: 'Open the order' })).toHaveAttribute(
      'href',
      `/orders/${COMMITMENT_ORDER}`,
    );
  });

  it('offers neither link to a session that may open neither page', async () => {
    open(MOVED_ONCE, READ_KEYS);
    await page();
    expect(screen.queryByRole('link', { name: 'Back to the call' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open the order' })).toBeNull();
  });

  it('offers the call to a session that reads the calls, and the order to one that reads the price, each alone', async () => {
    open(MOVED_ONCE, [...READ_KEYS, 'dispatch.read']);
    await page();
    expect(screen.getByRole('link', { name: 'Back to the call' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Open the order' })).toBeNull();
  });
});

describe('which order it is', () => {
  const sentence = () => document.querySelector('.ui-record-header__sentence')?.textContent ?? '';

  // Break caught (B10-08): a page that names no order (two orders that look alike are told apart by nothing), or one that takes the name from the address, a link or a label instead of from the order's own read.
  it('names the order by the code its own read gives, in the header and in the title of the tab', async () => {
    open(MOVED_ONCE, REVISE_WITH_LINKS, { [ORDER]: () => orderRead() });
    await page();
    await waitFor(() => {
      expect(sentence()).toBe(
        `Order ${ORDER_CODE_OF_THE_TESTS}. Promised for Mon 21 Dec 2026. First promised for Fri 18 Dec 2026.`,
      );
    });
    await waitFor(() => {
      expect(document.title).toBe(
        `The days promised · ${ORDER_CODE_OF_THE_TESTS} · Melarc Ops Portal`,
      );
    });
  });

  // Break caught (B10-08): the order's read, which carries the recipient's number in full (it is the order's own page's read), drawn on a page that needs only the order's code.
  it('draws nothing of the order but its code: no number of the recipient, whole or masked, from the read that names it', async () => {
    open(MOVED_ONCE, REVISE_WITH_LINKS, { [ORDER]: () => orderRead() });
    await page();
    await screen.findByText(new RegExp(`^Order ${ORDER_CODE_OF_THE_TESTS}\\.`));
    expect(document.body.textContent).not.toMatch(/233\s?24|024\s?123|\+233|0241234567/);
    expect(document.body.innerHTML).not.toMatch(/233241234567|024 123 4567/);
  });

  // Break caught (B10-08): the right order named for the wrong reason (the address trusted), which two orders with codes one character apart and the same recipient would expose: the page of one must name that one.
  it('names exactly the order whose identifier is in the address, between two orders that differ in one character and have the same recipient', async () => {
    api = installFakeApi(
      commitmentApi(REVISE_WITH_LINKS, {
        [LIST]: () => commitmentList(MOVED_ONCE),
        [ORDER]: () => orderRead(COMMITMENT_ORDER, ORDER_CODE_OF_THE_TESTS),
        [`GET /orders/${SIMILAR_ORDER}`]: () => orderRead(SIMILAR_ORDER, SIMILAR_ORDER_CODE),
        [`GET /orders/${SIMILAR_ORDER}/delivery-commitments`]: () => commitmentList(MOVED_ONCE),
      }),
    );
    const { unmount } = renderApp(`/orders/${COMMITMENT_ORDER}/delivery-commitment`);
    await screen.findByText(new RegExp(`^Order ${ORDER_CODE_OF_THE_TESTS}\\.`));
    expect(document.body.textContent).not.toContain(SIMILAR_ORDER_CODE);
    unmount();

    renderApp(`/orders/${SIMILAR_ORDER}/delivery-commitment`);
    await screen.findByText(new RegExp(`^Order ${SIMILAR_ORDER_CODE}\\.`));
    expect(document.body.textContent).not.toContain(ORDER_CODE_OF_THE_TESTS);
    // Each page asked for its own order and no other.
    const asked = api.requests.map((request) => new URL(request.url).pathname);
    expect(asked).toContain(`/api/v1/orders/${SIMILAR_ORDER}`);
  });

  // Break caught (B10-08): the code of another order drawn under this page's address because the read of one order was answered with another (the judge of the read names the order it is for).
  it('never names an order by an answer that is for another order', async () => {
    open(MOVED_ONCE, REVISE_WITH_LINKS, {
      [ORDER]: () => orderRead(SIMILAR_ORDER, SIMILAR_ORDER_CODE),
    });
    await page();
    expect(await screen.findByText(/The order’s code could not be read just now\./)).toBeVisible();
    expect(document.body.textContent).not.toContain(SIMILAR_ORDER_CODE);
    // The page works as it did: the history is there.
    expect(entries()).toHaveLength(2);
  });

  // Break caught (B10-08): a code from the address (a label in the query, a name in the hash) drawn as the order's identity.
  it('takes nothing of the order’s name from the address', async () => {
    open(
      MOVED_ONCE,
      REVISE_WITH_LINKS,
      { [ORDER]: () => orderRead() },
      `/orders/${COMMITMENT_ORDER}/delivery-commitment?order=ACC-OR-LABEL1&code=ACC-OR-LABEL2#ACC-OR-LABEL3`,
    );
    await page();
    await screen.findByText(new RegExp(`^Order ${ORDER_CODE_OF_THE_TESTS}\\.`));
    expect(document.body.textContent).not.toMatch(/LABEL/);
    expect(document.title).not.toMatch(/LABEL/);
  });

  // Break caught (B10-08): a read of the order sent for a session that may not read it (forcing a broader permission), or a page that is told as if it named the order when it cannot.
  it('says plainly that the order’s code is not shown to a session that may not read the price, asks for no order, and keeps the page', async () => {
    open(MOVED_ONCE, REVISE_KEYS);
    await page();
    await waitFor(() => {
      expect(sentence()).toBe(
        'The order’s code is not shown to your account. Promised for Mon 21 Dec 2026. First promised for Fri 18 Dec 2026.',
      );
    });
    expect(
      api.requests.some(
        (request) => new URL(request.url).pathname === `/api/v1/orders/${COMMITMENT_ORDER}`,
      ),
    ).toBe(false);
    expect(entries()).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Move the day' })).toBeVisible();
    expect(document.title).toBe('The days promised · Melarc Ops Portal');
  });

  // Break caught (B10-08): a failed read of the order that stops the page (nothing is lost but the name), or one that is told as if the code were shown.
  it('says that the code could not be read when the order’s read fails, and keeps the page working', async () => {
    open(MOVED_ONCE, REVISE_WITH_LINKS, { [ORDER]: () => refusal(500, 'INTERNAL_ERROR') });
    await page();
    await waitFor(() => {
      expect(sentence()).toBe(
        'The order’s code could not be read just now. Promised for Mon 21 Dec 2026. First promised for Fri 18 Dec 2026.',
      );
    });
    expect(entries()).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Move the day' })).toBeVisible();
  });
});

describe('a direct link', () => {
  // Break caught: an address that is not an order's identifier sent to the API as it is (a path made of text), or a page drawn for nothing.
  it('is not found for an address that is not an order’s identifier, and asks the API for nothing', async () => {
    open(MOVED_ONCE, READ_KEYS, {}, '/orders/not-an-order/delivery-commitment');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
    expect(api.requests.some((request) => request.url.includes('delivery-commitment'))).toBe(false);
  });

  it('opens at its own address and reads the history of that order, and of the order only what names it, and nothing of the call', async () => {
    open(MOVED_ONCE, REVISE_WITH_LINKS, { [ORDER]: () => orderRead() });
    await page();
    await screen.findByText(new RegExp(`^Order ${ORDER_CODE_OF_THE_TESTS}\\.`));
    const reads = api.requests
      .filter((request) => request.method === 'GET')
      .map((request) => new URL(request.url).pathname.replace(/^\/api\/v1/, ''))
      .filter((path) => path.startsWith('/orders'));
    expect(reads.toSorted()).toEqual(
      [
        `/orders/${COMMITMENT_ORDER}`,
        `/orders/${COMMITMENT_ORDER}/delivery-commitments`,
      ].toSorted(),
    );
    expect(writes()).toHaveLength(0);
  });

  it('reads the order named in the address in lower case even when it is typed in upper case', async () => {
    open(
      MOVED_ONCE,
      READ_KEYS,
      {},
      `/orders/${COMMITMENT_ORDER.toUpperCase()}/delivery-commitment`,
    );
    await page();
    expect(entries()).toHaveLength(2);
  });

  it('names the page in the title of the tab', async () => {
    open(MOVED_ONCE);
    await page();
    await waitFor(() => {
      expect(document.title).toBe('The days promised · Melarc Ops Portal');
    });
  });
});

describe('an order that holds no promise', () => {
  // Break caught: an order with no promise told as one promised for a day, or offered the act of moving it (there is no day to move).
  it('says there is none, and offers no act even to a session that may move a day', async () => {
    open([], REVISE_KEYS);
    await page();
    expect(screen.getByText(/No day is promised for this order yet\./)).toBeVisible();
    expect(
      screen.getByText('This order has no promise on record: there is no day to show or to move.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Move the day' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(writes()).toHaveLength(0);
  });
});

describe('a narrow screen', () => {
  // Break caught: the history drawn as a table that scrolls sideways at 320 px; the promises are a list of steps whose words wrap.
  it('draws the promises as a list and no table, with the form beside the history in one column', async () => {
    narrowRoom();
    open(FULL_HISTORY, REVISE_KEYS);
    await page();
    expect(screen.queryByRole('table')).toBeNull();
    expect(entries()).toHaveLength(6);
    expect(screen.getByRole('button', { name: 'Move the day' })).toBeVisible();
  });
});

describe('the one who reads and the one who may move the day', () => {
  // Break caught: the act drawn for a session that lacks its key, which the server would then refuse after the officer had filled the form.
  it('tells a session without the key what it may not do, and makes no write request', async () => {
    open(MOVED_ONCE, READ_KEYS);
    await page();
    expect(
      screen.getByText(
        'Your account can’t move a delivery day. Ask an administrator for access. You can read the days promised.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Move the day' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('group', { name: /The new day/ })).toBeNull();
    // The whole history is read all the same.
    expect(entries()).toHaveLength(2);
    expect(writes()).toHaveLength(0);
  });

  it('offers the act to a session that holds the key', async () => {
    open(MOVED_ONCE, REVISE_KEYS);
    await page();
    expect(screen.getByRole('button', { name: 'Move the day' })).toBeVisible();
    expect(screen.queryByText(/Your account can’t move a delivery day/)).toBeNull();
  });

  // Break caught: a session without the key to read at all that is shown the page, or asked for the history.
  it('is refused at the door, in words and with no read, to a session that lacks the key to read', async () => {
    open(MOVED_ONCE, ['dispatch.read']);
    expect(
      await screen.findByText(
        'Your account can’t see the days promised for a delivery. Ask an administrator for access.',
      ),
    ).toBeVisible();
    expect(api.requests.some((request) => request.url.includes('delivery-commitments'))).toBe(
      false,
    );
  });
});

describeInterfaceStates('the days promised', {
  loading: {
    test: async () => {
      open(MOVED_ONCE, READ_KEYS, { [LIST]: () => new Promise<Response>(() => undefined) });
      expect(await screen.findByText('Loading the days promised…')).toBeVisible();
    },
  },
  empty: {
    test: async () => {
      open([], REVISE_KEYS);
      expect(await screen.findByText(/No day is promised for this order yet\./)).toBeVisible();
    },
  },
  'validation error': {
    test: async () => {
      const { user } = open(MOVED_ONCE, REVISE_KEYS);
      await user.click(await screen.findByRole('button', { name: 'Move the day' }));
      expect(await screen.findByText('Choose the new day.')).toBeVisible();
      expect(screen.getByText('Choose who asked for the new day.')).toBeVisible();
      expect(screen.getByText('Choose why the day is moved.')).toBeVisible();
      expect(writes()).toHaveLength(0);
    },
  },
  error: {
    test: async () => {
      open(MOVED_ONCE, READ_KEYS, { [LIST]: () => refusal(500, 'INTERNAL_ERROR') });
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The days promised for this order could not be loaded.',
      );
      expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
    },
  },
  retry: {
    test: async () => {
      let reads = 0;
      const { user } = open(MOVED_ONCE, READ_KEYS, {
        [LIST]: () => {
          reads += 1;
          return reads === 1 ? refusal(500, 'INTERNAL_ERROR') : commitmentList(MOVED_ONCE);
        },
      });
      await user.click(await screen.findByRole('button', { name: 'Try again' }));
      await page();
      expect(entries()).toHaveLength(2);
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      const { user } = open(MOVED_ONCE, REVISE_KEYS, {
        [REVISE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'etag_mismatch' }),
      });
      await page();
      await user.click(
        within(await screen.findByRole('group', { name: /The new day/ })).getByRole('textbox'),
      );
      await user.keyboard('22122026');
      await user.click(screen.getByRole('radio', { name: 'The sender' }));
      await user.selectOptions(screen.getByLabelText(/^Why/), 'SENDER_SCHEDULED');
      await user.click(screen.getByRole('button', { name: 'Move the day' }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Move the promised day?' });
      await user.click(within(dialog).getByRole('button', { name: 'Move the day' }));
      expect(
        await within(dialog).findByText(/The promise changed after you opened it/),
      ).toBeVisible();
      expect(within(dialog).getByRole('button', { name: 'Reload the record' })).toBeVisible();
    },
  },
  success: {
    test: async () => {
      const { user } = open(MOVED_ONCE, REVISE_KEYS, {
        [REVISE]: () => revisedAnswer(),
      });
      await page();
      await user.click(
        within(await screen.findByRole('group', { name: /The new day/ })).getByRole('textbox'),
      );
      await user.keyboard('22122026');
      await user.click(screen.getByRole('radio', { name: 'The sender' }));
      await user.selectOptions(screen.getByLabelText(/^Why/), 'SENDER_SCHEDULED');
      await user.click(screen.getByRole('button', { name: 'Move the day' }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Move the promised day?' });
      await user.click(within(dialog).getByRole('button', { name: 'Move the day' }));
      expect(
        await screen.findByText(/The order is now promised for Tue 22 Dec 2026/),
      ).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open(MOVED_ONCE, READ_KEYS, { [LIST]: () => refusal(403, 'PERMISSION_DENIED') });
      expect(
        await screen.findByText(
          'Your account can’t see the days promised for a delivery. Ask an administrator for access.',
        ),
      ).toBeVisible();
    },
  },
});
