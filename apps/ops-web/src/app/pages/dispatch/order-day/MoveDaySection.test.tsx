import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import {
  AFTER_BOTH_MOVES,
  ASK_KEYS,
  COMMITMENT_ORDER,
  creditBody,
  NEXT_ORDER_VERSION,
  ORDER_CODE_OF_THE_TESTS,
  ORDER_VERSION,
  LIST_VERSION,
  MONDAY_ONLY,
  MOVED_ONCE,
  NEXT_LIST_VERSION,
  REVISE_KEYS,
  REVISE_WITH_LINKS,
  commitmentApi,
  commitmentList,
  orderRead,
  promise,
  replayOfA,
  revisedAnswer,
  SIMILAR_ORDER,
  SIMILAR_ORDER_CODE,
  termsChangeAnswer,
  termsChangeBody,
} from '../../../../test-support/commitment-fixture';
import {
  installFakeApi,
  json,
  type FakeApi,
  type Handler,
} from '../../../../test-support/fake-api';
import { termsChangeWithShares } from '../../../../test-support/orders-fixture';
import { renderApp } from '../../../../test-support/render-app';
import { etag, refusal } from '../../../../test-support/staff-api';
import { commitmentKey } from '../../../../platform/dispatch/use-commitment-queries';
import {
  confirmationQueueKey,
  confirmationRecordKey,
  heldParcelsKey,
} from '../../../../platform/dispatch/use-confirmation-queries';
import { poolKey, runListKey } from '../../../../platform/dispatch/use-planning-queries';
import { runKey } from '../../../../platform/dispatch/use-run-queries';
import { orderKey } from '../../../../platform/hub-orders/use-orders-queries';
import {
  COMMITMENT_RULES,
  COMMITMENT_WORDS,
  DAY_PRICE_RULES,
} from '../../../../platform/problem/commitment-copy';
import { cannotText } from '../../../../platform/problem/capability-words';
import { ORDERS_WORDS } from '../../../../platform/problem/orders-copy';

/**
 * Moving the day of an order on a request (`reviseDeliveryCommitment`; SLICE-002, E5, R8): the form (a day, who asked, why: a reason only of the one who asked, nothing chosen for the officer), the
 * question that states what moving the day does, **one request under the version of the list that was read and a key**, a lost answer sent again unchanged, a stale version read again with what the officer
 * chose kept, **a refusal told with what to do next** and a link where there is one the session may follow, and what is read again after a move. The read of the history is `DeliveryCommitmentPage.test.tsx`.
 */
const LIST = `GET /orders/${COMMITMENT_ORDER}/delivery-commitments`;
const REVISE = `POST /orders/${COMMITMENT_ORDER}/delivery-commitment`;
const ORDER = `GET /orders/${COMMITMENT_ORDER}`;
const TERMS = `POST /orders/${COMMITMENT_ORDER}/terms-change`;
const SUMMARY = 'GET /ops/queue-summary';
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OTHER_ORDER = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
const RUN = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  keys: readonly string[] = REVISE_KEYS,
  handlers: Record<string, Handler> = {},
  items: readonly unknown[] = MOVED_ONCE,
) {
  // A session that holds the price key reads the order, which names it (B10-08): a test that is about something else answers that read as the API would.
  const named: Record<string, Handler> = keys.includes('pricing.read')
    ? { [ORDER]: () => orderRead() }
    : {};
  api = installFakeApi(
    commitmentApi(keys, { [LIST]: () => commitmentList(items), ...named, ...handlers }),
  );
  return renderApp(`/orders/${COMMITMENT_ORDER}/delivery-commitment`);
}

/** The nth of a list that is known to have one: a test of a step that is not there fails by saying so, and not by a type assertion. */
const nth = <T,>(list: readonly T[], index: number): T => {
  const found = list[index];
  if (found === undefined)
    throw new Error(`There is no ${String(index)}th of ${String(list.length)}.`);
  return found;
};

const sent = (route: string) =>
  api.requests.filter(
    (request) =>
      `${request.method} ${new URL(request.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );
const bodyOf = async (route: string, index = -1): Promise<unknown> =>
  (await sent(route).at(index)?.clone().json()) as unknown;
const page = async (): Promise<void> => {
  await screen.findByRole('heading', { level: 1, name: 'The days promised' });
};

/** The day is typed into the date field: the digits of day, month and year, which the field puts its slashes into. */
async function typeDay(user: UserEvent, digits: string): Promise<void> {
  const group = await screen.findByRole('group', { name: /The new day/ });
  await user.click(within(group).getByRole('textbox'));
  await user.keyboard(digits);
}
const dayField = () =>
  within(screen.getByRole('group', { name: /The new day/ })).getByRole('textbox');
const reasonField = () => screen.getByLabelText(/^Why/);
const optionsOf = (select: HTMLElement): string[] =>
  within(select)
    .getAllByRole('option')
    .map((option) => option.textContent);
const valuesOf = (select: HTMLElement): string[] =>
  within(select)
    .getAllByRole('option')
    .map((option) => (option as HTMLOptionElement).value);

/** The form filled as the sender's request for the 22nd, which the contract's own example is. */
async function fillAsSender(user: UserEvent): Promise<void> {
  await typeDay(user, '22122026');
  await user.click(screen.getByRole('radio', { name: 'The sender' }));
  await user.selectOptions(reasonField(), 'SENDER_SCHEDULED');
}
const question = () => screen.findByRole('alertdialog', { name: 'Move the promised day?' });
const asking = async (user: UserEvent): Promise<HTMLElement> => {
  await user.click(screen.getByRole('button', { name: 'Move the day' }));
  return question();
};
const confirm = (user: UserEvent, dialog: HTMLElement) =>
  user.click(within(dialog).getByRole('button', { name: 'Move the day' }));

describe('the form that moves the day', () => {
  // Break caught: a party or a reason chosen for the officer (a decision nobody made), a reason offered to a party that does not own it, or the system's reason offered at all.
  it('starts with nothing chosen and offers a reason only of the party that asked, and never the system’s', async () => {
    const { user } = open();
    await page();
    const parties = within(
      screen.getByRole('group', { name: /Who asked for the new day/ }),
    ).getAllByRole('radio');
    expect(parties.map((radio) => (radio as HTMLInputElement).labels?.[0]?.textContent)).toEqual([
      'The recipient',
      'The sender',
      'Melarc',
    ]);
    expect(parties.some((radio) => (radio as HTMLInputElement).checked)).toBe(false);
    expect(dayField()).toHaveValue('');
    // No party yet: no reason can be chosen, and none is chosen.
    expect(reasonField()).toBeDisabled();
    expect(optionsOf(reasonField())).toEqual(['Choose who asked first']);

    await user.click(screen.getByRole('radio', { name: 'The recipient' }));
    expect(reasonField()).toBeEnabled();
    expect(optionsOf(reasonField())).toEqual([
      'Choose a reason',
      'The recipient asked for another day',
    ]);
    expect(reasonField()).toHaveValue('');

    await user.click(screen.getByRole('radio', { name: 'The sender' }));
    expect(optionsOf(reasonField())).toEqual([
      'Choose a reason',
      'The sender scheduled another day',
    ]);

    await user.click(screen.getByRole('radio', { name: 'Melarc' }));
    expect(optionsOf(reasonField())).toEqual([
      'Choose a reason',
      'The corridor’s schedule',
      'Melarc could not keep the day',
    ]);
    expect(reasonField()).toHaveValue('');
    for (const party of ['The recipient', 'The sender', 'Melarc']) {
      await user.click(screen.getByRole('radio', { name: party }));
      expect(valuesOf(reasonField())).not.toContain('CONTACT_UNSUCCESSFUL');
      expect(document.body.textContent).not.toMatch(
        /Nobody was reached, and the next day was queued/,
      );
    }
  });

  // Break caught: a reason that stays chosen after the party it belongs to is changed, so that a wrong pair is sent or one the officer cannot see is.
  it('clears the reason when the party changes to one it does not belong to, and does not bring it back', async () => {
    const { user } = open();
    await page();
    await user.click(screen.getByRole('radio', { name: 'Melarc' }));
    await user.selectOptions(reasonField(), 'MELARC_DELAY');
    expect(reasonField()).toHaveValue('MELARC_DELAY');
    await user.click(screen.getByRole('radio', { name: 'The recipient' }));
    expect(reasonField()).toHaveValue('');
    await user.click(screen.getByRole('radio', { name: 'Melarc' }));
    expect(reasonField()).toHaveValue('');
  });

  // Break caught: a customer's own request left to read as Melarc's failure.
  it('says, beside the reason of the recipient, that a day moved at their request is not a Melarc miss', async () => {
    const { user } = open();
    await page();
    await user.click(screen.getByRole('radio', { name: 'The recipient' }));
    expect(
      screen.queryByText('A day moved at the recipient’s request is not a Melarc miss.'),
    ).toBeNull();
    await user.selectOptions(reasonField(), 'CUSTOMER_DEFERRED');
    expect(
      screen.getByText('A day moved at the recipient’s request is not a Melarc miss.'),
    ).toBeVisible();
    await user.click(screen.getByRole('radio', { name: 'The sender' }));
    expect(
      screen.queryByText('A day moved at the recipient’s request is not a Melarc miss.'),
    ).toBeNull();
  });

  // Break caught: a time of day offered beside the day, or the day asked for as a time.
  it('asks for a day and no time', async () => {
    open();
    await page();
    expect(screen.getByText('A day, not a time: Melarc offers no delivery time.')).toBeVisible();
    expect(document.querySelector('input[type="time"]')).toBeNull();
  });

  // Break caught: a form that is not ready sent (the server's refusal is then the only word the officer has), or errors with no place to put focus.
  it('says which field is missing, sends nothing, and puts focus on the first of them', async () => {
    const { user } = open();
    await page();
    await user.click(screen.getByRole('button', { name: 'Move the day' }));
    expect(await screen.findByText('Choose the new day.')).toBeVisible();
    expect(screen.getByText('Choose who asked for the new day.')).toBeVisible();
    expect(screen.getByText('Choose why the day is moved.')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(sent(REVISE)).toHaveLength(0);
    await waitFor(() => {
      expect(dayField()).toHaveFocus();
    });
  });

  it('marks only the field that is missing', async () => {
    const { user } = open();
    await page();
    await typeDay(user, '22122026');
    await user.click(screen.getByRole('radio', { name: 'The sender' }));
    await user.click(screen.getByRole('button', { name: 'Move the day' }));
    expect(await screen.findByText('Choose why the day is moved.')).toBeVisible();
    expect(screen.queryByText('Choose the new day.')).toBeNull();
    expect(screen.queryByText('Choose who asked for the new day.')).toBeNull();
    expect(sent(REVISE)).toHaveLength(0);
  });

  // Break caught: a half-typed day taken for a day (the date field gives none until it is whole).
  it('does not take a half-typed day for one', async () => {
    const { user } = open();
    await page();
    await typeDay(user, '2212');
    await user.click(screen.getByRole('radio', { name: 'The sender' }));
    await user.selectOptions(reasonField(), 'SENDER_SCHEDULED');
    await user.click(screen.getByRole('button', { name: 'Move the day' }));
    expect(await screen.findByText('Choose the new day.')).toBeVisible();
    expect(sent(REVISE)).toHaveLength(0);
  });
});

describe('the question before the day is moved', () => {
  // Break caught: a move confirmed without the officer being told what it does (the stop leaving the draft, the approval ending, the call needed again), or without a review of what will be sent.
  it('states what moving the day does, in plain words, with the review of what will be sent', async () => {
    const { user } = open();
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    expect(
      within(dialog).getByText(
        'The order is promised for the new day. The promise it has now stays in the history, unchanged.',
      ),
    ).toBeVisible();
    expect(
      within(dialog).getByText(
        'A live approval of this parcel’s load ends, and the rider’s own confirmation call is needed again for the new day.',
      ),
    ).toBeVisible();
    // What will be sent, in words: the day now, the new day, who asked and why.
    expect(
      within(dialog)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toEqual(['Promised now', 'New day', 'Asked by', 'Why']);
    expect(
      within(dialog)
        .getAllByRole('definition')
        .map((fact) => fact.textContent),
    ).toEqual([
      'Mon 21 Dec 2026',
      'Tue 22 Dec 2026',
      'The sender',
      'The sender scheduled another day',
    ]);
    expect(sent(REVISE)).toHaveLength(0);
  });

  // Break caught: a cancel that sends the move anyway, or that loses what the officer chose.
  it('changes nothing when it is cancelled, and keeps what was chosen', async () => {
    const { user } = open();
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(sent(REVISE)).toHaveLength(0);
    expect(dayField()).toHaveValue('22/12/2026');
    expect(screen.getByRole('radio', { name: 'The sender' })).toBeChecked();
    expect(reasonField()).toHaveValue('SENDER_SCHEDULED');
  });

  // Break caught: a form that cannot be completed or left without a pointer (Enter does not ask, Escape does not close, focus is lost).
  it('is reached by Enter in the day field, closed by Escape, and gives focus back to what opened it', async () => {
    const { user } = open();
    await page();
    await fillAsSender(user);
    await user.click(dayField());
    await user.keyboard('{Enter}');
    const dialog = await question();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(sent(REVISE)).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Move the day' })).toHaveFocus();
  });
});

describe('the move', () => {
  // Break caught: a header the operation does not declare or a version that is not the list's, a body with a member the contract has no place for (a time of day), or a key that is not fresh.
  it('sends the day, who asked and why, under the version of the list as it was read and a fresh key, and nothing else', async () => {
    const { user } = open(REVISE_KEYS, { [REVISE]: () => revisedAnswer() });
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    await waitFor(() => {
      expect(sent(REVISE)).toHaveLength(1);
    });
    expect(await bodyOf(REVISE)).toEqual({
      committed_date: '2026-12-22',
      requested_by_party: 'SENDER',
      change_reason_code: 'SENDER_SCHEDULED',
    });
    const request = sent(REVISE)[0];
    expect(request?.headers.get('If-Match')).toBe(`"${LIST_VERSION}"`);
    expect(request?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
  });

  // Break caught: the new day, the one before it or the first day lost from the answer, or "it needs a call" said when nothing was reset (or the reverse).
  it('tells the new day, the day before it and the first day, and that the call was reset', async () => {
    const { user } = open(REVISE_KEYS, { [REVISE]: () => revisedAnswer() });
    await page();
    await fillAsSender(user);
    await confirm(user, await asking(user));
    const done = await screen.findByText('The order is now promised for Tue 22 Dec 2026.');
    expect(done).toBeVisible();
    expect(
      screen.getByText(
        'Before this it was promised for Mon 21 Dec 2026, and first for Fri 18 Dec 2026.',
      ),
    ).toBeVisible();
    expect(screen.getByText('The parcel needs a call for the new day.')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // Break caught (B10-07, "Original day"): the first day told as the standard service day. A day asked for at intake makes the first promise another day (migration 0217), and the answer says which: the
  // first day is the first promise's own committed day, which the page tells as it is given and never as the standard day of the promise it made.
  it('tells the first day as the answer gives it, which a day asked for at intake makes another day than the standard service day', async () => {
    const { user } = open(
      REVISE_KEYS,
      {
        [REVISE]: () =>
          revisedAnswer({
            commitment: promise({
              sequence: 2,
              default_date: '2026-12-18',
              requested_date: '2026-12-22',
              committed_date: '2026-12-22',
              change_reason_code: 'SENDER_SCHEDULED',
              requested_by_party: 'SENDER',
            }),
            previous_committed_date: '2026-12-21',
            original_committed_date: '2026-12-21',
          }),
      },
      [promise({ requested_date: '2026-12-21', committed_date: '2026-12-21' })],
    );
    await page();
    await fillAsSender(user);
    await confirm(user, await asking(user));
    expect(
      await screen.findByText(
        'Before this it was promised for Mon 21 Dec 2026, and first for Mon 21 Dec 2026.',
      ),
    ).toBeVisible();
    expect(document.body.textContent).not.toMatch(/first for Fri 18 Dec 2026/);
  });

  it('says that no confirmation was reset when the answer says none was', async () => {
    const { user } = open(REVISE_KEYS, {
      [REVISE]: () => revisedAnswer({ confirmation_reset: false }),
    });
    await page();
    await fillAsSender(user);
    await confirm(user, await asking(user));
    expect(await screen.findByText('No confirmation was reset.')).toBeVisible();
    expect(screen.queryByText('The parcel needs a call for the new day.')).toBeNull();
  });

  // Break caught: the page still showing the old day after the move (the history not read again), or the new promise not marked as the one in force.
  it('reads the history again and shows the new promise in force, the old one kept and replaced', async () => {
    let reads = 0;
    const third = promise({
      sequence: 3,
      requested_date: '2026-12-22',
      committed_date: '2026-12-22',
      change_reason_code: 'SENDER_SCHEDULED',
      requested_by_party: 'SENDER',
      created_at: '2026-12-17T08:00:00.000Z',
    });
    const { user } = open(REVISE_KEYS, {
      [REVISE]: () => revisedAnswer(),
      [LIST]: () => {
        reads += 1;
        return reads === 1
          ? commitmentList(MOVED_ONCE)
          : commitmentList(
              [
                MOVED_ONCE[0],
                { ...(MOVED_ONCE[1] as object), superseded_at: '2026-12-17T08:00:00.000Z' },
                third,
              ],
              NEXT_LIST_VERSION,
            );
      },
    });
    await page();
    await fillAsSender(user);
    await confirm(user, await asking(user));
    expect(
      await screen.findByText(
        /Promised for Tue 22 Dec 2026\. First promised for Fri 18 Dec 2026\./,
      ),
    ).toBeVisible();
    const items = Array.from(
      screen.getByRole('list', { name: 'Every promise of the record' }).children,
    ) as HTMLElement[];
    expect(items).toHaveLength(3);
    expect(items.map((item) => item.getAttribute('aria-current'))).toEqual([null, null, 'step']);
    expect(within(nth(items, 1)).getByText('Replaced 17 Dec, 08:00.')).toBeVisible();
    expect(reads).toBe(2);
  });

  // Break caught: a form that keeps the move that was just made, to be sent again by a second press, or a success that stays when another move is begun.
  it('empties the form after a move, and the words of the move go when another is begun', async () => {
    const { user } = open(REVISE_KEYS, { [REVISE]: () => revisedAnswer() });
    await page();
    await fillAsSender(user);
    await confirm(user, await asking(user));
    await screen.findByText('The order is now promised for Tue 22 Dec 2026.');
    expect(dayField()).toHaveValue('');
    expect(screen.getByRole('radio', { name: 'The sender' })).not.toBeChecked();
    expect(reasonField()).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'Melarc' }));
    expect(screen.queryByText('The order is now promised for Tue 22 Dec 2026.')).toBeNull();
  });
});

describe('what a move makes out of date', () => {
  // Break caught: a page that shows the parcel (the call's record, the queue of the calls, the held parcels, the ready pool, the day's runs, a run, the order) as it was before the move.
  it('is read again: the call, its queue, the held parcels, the pool, the runs, any run and the order, and nothing of another order', async () => {
    const view = open(REVISE_KEYS, { [REVISE]: () => revisedAnswer() });
    const cache = view.queryClient;
    const mine = {
      call: confirmationRecordKey(COMMITMENT_ORDER),
      queue: [...confirmationQueueKey, null, null, null, null, null],
      held: [...heldParcelsKey, null, null, null],
      pool: [...poolKey, null, null, null, null],
      runs: [...runListKey, null, null, null, null, null, null],
      run: [...runKey(RUN), null],
      order: orderKey(COMMITMENT_ORDER),
    };
    const others = {
      call: confirmationRecordKey(OTHER_ORDER),
      order: orderKey(OTHER_ORDER),
    };
    for (const key of [...Object.values(mine), ...Object.values(others)]) {
      cache.setQueryData(key, { seeded: true });
    }
    const stateOf = (key: readonly unknown[]) =>
      cache.getQueryCache().find({ queryKey: key })?.state;
    await page();
    for (const [name, key] of Object.entries(mine)) {
      expect(stateOf(key)?.isInvalidated, `${name} before`).toBe(false);
    }
    await fillAsSender(view.user);
    await confirm(view.user, await asking(view.user));
    await screen.findByText('The order is now promised for Tue 22 Dec 2026.');
    for (const [name, key] of Object.entries(mine)) {
      expect(stateOf(key)?.isInvalidated, `${name} after`).toBe(true);
    }
    for (const [name, key] of Object.entries(others)) {
      expect(stateOf(key)?.isInvalidated, `${name} of another order`).toBe(false);
    }
    // The page’s own history is read again and is the one key it reads under.
    expect(cache.getQueryCache().find({ queryKey: commitmentKey(COMMITMENT_ORDER) })).toBeDefined();
  });

  // Break caught: a count of the menu left as it was before a move.
  it('reads the counts of the queues again, once, after the move', async () => {
    const { user } = open(REVISE_KEYS, { [REVISE]: () => revisedAnswer() });
    await page();
    await fillAsSender(user);
    await waitFor(() => {
      expect(sent(SUMMARY).length).toBeGreaterThan(0);
    });
    const before = sent(SUMMARY).length;
    await confirm(user, await asking(user));
    await screen.findByText('The order is now promised for Tue 22 Dec 2026.');
    await waitFor(() => {
      expect(sent(SUMMARY).length).toBe(before + 1);
    });
  });

  // Break caught: a read again that is not made when the move is refused, or a move reported done when it was refused.
  it('is not read again when the move was refused, and nothing is reported done', async () => {
    const view = open(REVISE_KEYS, {
      [REVISE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'no_change' }),
    });
    view.queryClient.setQueryData(confirmationRecordKey(COMMITMENT_ORDER), { seeded: true });
    await page();
    await fillAsSender(view.user);
    const dialog = await asking(view.user);
    await confirm(view.user, dialog);
    await within(dialog).findByText(COMMITMENT_RULES.no_change.text);
    expect(
      view.queryClient.getQueryCache().find({ queryKey: confirmationRecordKey(COMMITMENT_ORDER) })
        ?.state.isInvalidated,
    ).toBe(false);
    expect(screen.queryByText(/The order is now promised for/)).toBeNull();
  });
});

describe('a lost answer', () => {
  // Break caught: a retry that is a second move (a fresh key), a different act (another body or version), or no way to tell whether the first was done.
  it('is sent again under the same key, the same version and the same body, and moves the day once', async () => {
    let posts = 0;
    const { user } = open(REVISE_KEYS, {
      [REVISE]: () => {
        posts += 1;
        return posts === 1 ? Promise.reject(new TypeError('Failed to fetch')) : revisedAnswer();
      },
    });
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    expect(
      await within(dialog).findByText(/We could not confirm whether this was done/),
    ).toBeVisible();
    // The form cannot be changed while the outcome is in doubt: the dialog stays and offers the two ways out.
    expect(within(dialog).queryByRole('button', { name: 'Cancel' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await screen.findByText('The order is now promised for Tue 22 Dec 2026.');
    expect(sent(REVISE)).toHaveLength(2);
    const [first, second] = sent(REVISE);
    expect(first?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(second?.headers.get('Idempotency-Key')).toBe(first?.headers.get('Idempotency-Key'));
    expect(second?.headers.get('If-Match')).toBe(first?.headers.get('If-Match'));
    expect(second?.headers.get('If-Match')).toBe(`"${LIST_VERSION}"`);
    expect(await second?.clone().json()).toEqual(await first?.clone().json());
  });

  // Break caught: the doubt settled by sending again, when the officer asked to look at the record (which would make a second move if the first was done), or a look that leaves the old key in force for the next move.
  it('can be looked at instead: the history is read again, nothing is sent again, and the next move is a new one', async () => {
    let reads = 0;
    let posts = 0;
    const { user } = open(REVISE_KEYS, {
      [REVISE]: () => {
        posts += 1;
        return posts === 1 ? Promise.reject(new TypeError('Failed to fetch')) : revisedAnswer();
      },
      [LIST]: () => {
        reads += 1;
        return commitmentList(MOVED_ONCE, reads === 1 ? LIST_VERSION : NEXT_LIST_VERSION);
      },
    });
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    await within(dialog).findByText(/We could not confirm whether this was done/);
    await user.click(within(dialog).getByRole('button', { name: 'Check the record' }));
    await waitFor(() => {
      expect(reads).toBe(2);
    });
    expect(sent(REVISE)).toHaveLength(1);
    // What the officer chose is still there, and confirming now is a new act under the new version and a new key.
    await confirm(user, await question());
    await screen.findByText('The order is now promised for Tue 22 Dec 2026.');
    expect(sent(REVISE)).toHaveLength(2);
    const [first, second] = sent(REVISE);
    expect(second?.headers.get('Idempotency-Key')).not.toBe(first?.headers.get('Idempotency-Key'));
    expect(second?.headers.get('If-Match')).toBe(`"${NEXT_LIST_VERSION}"`);
  });
});

describe('a version that changed', () => {
  // Break caught: a page that sits on the version the server has moved (it reads again only when a button is pressed, so the question still shows the old day), a refusal that loses what the officer
  // chose, or one that sends the old version again.
  it('is told as it is and the history is read again at once, with what was chosen kept, and the next move goes under the new version', async () => {
    let reads = 0;
    let posts = 0;
    const third = promise({
      sequence: 3,
      committed_date: '2026-12-23',
      change_reason_code: 'MELARC_DELAY',
      requested_by_party: 'MELARC',
      created_at: '2026-12-17T07:00:00.000Z',
    });
    const moved = [
      MOVED_ONCE[0],
      { ...(MOVED_ONCE[1] as object), superseded_at: '2026-12-17T07:00:00.000Z' },
      third,
    ];
    const { user } = open(REVISE_KEYS, {
      [REVISE]: () => {
        posts += 1;
        return posts === 1
          ? refusal(409, 'STATE_CONFLICT', { rule: 'etag_mismatch', next_action: 'READ_IT_AGAIN' })
          : revisedAnswer();
      },
      [LIST]: () => {
        reads += 1;
        return reads === 1
          ? commitmentList(MOVED_ONCE, LIST_VERSION)
          : commitmentList(moved, NEXT_LIST_VERSION);
      },
    });
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    expect(within(dialog).getByText('Mon 21 Dec 2026')).toBeVisible();
    await confirm(user, dialog);
    expect(await within(dialog).findByText(COMMITMENT_RULES.etag_mismatch.text)).toBeVisible();
    // The history is read again without a press, and the question shows the day the order holds now, which another officer chose.
    await waitFor(() => {
      expect(reads).toBe(2);
    });
    expect(await within(dialog).findByText('Wed 23 Dec 2026')).toBeVisible();
    // The way out of the refusal is the record, and what was chosen is kept all through.
    expect(within(dialog).getByRole('button', { name: 'Reload the record' })).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(reads).toBe(3);
    });
    const again = await question();
    expect(within(again).getByText('Tue 22 Dec 2026')).toBeVisible();
    expect(dayField()).toHaveValue('22/12/2026');
    await confirm(user, again);
    await screen.findByText('The order is now promised for Tue 22 Dec 2026.');
    const [first, second] = sent(REVISE);
    expect(first?.headers.get('If-Match')).toBe(`"${LIST_VERSION}"`);
    expect(second?.headers.get('If-Match')).toBe(`"${NEXT_LIST_VERSION}"`);
    expect(second?.headers.get('Idempotency-Key')).not.toBe(first?.headers.get('Idempotency-Key'));
    expect(await second?.clone().json()).toEqual(await first?.clone().json());
  });

  // Break caught: a parcel moved to another run meanwhile that is told as a refusal with nothing read, so that the officer confirms again on a history that is out of date.
  it('is read again at once for a parcel that was moved meanwhile, and for no other refusal', async () => {
    const { user } = open(REVISE_KEYS, {
      [REVISE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'stop_moved' }),
    });
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    await within(dialog).findByText(COMMITMENT_RULES.stop_moved.text);
    await waitFor(() => {
      expect(sent(LIST)).toHaveLength(2);
    });
  });
});

describe('a refusal', () => {
  type Case = readonly [
    rule: keyof typeof COMMITMENT_RULES,
    status: number,
    code: string,
    link: { readonly name: string; readonly href: string } | undefined,
  ];
  const HELD_LINK = { name: 'Open the held parcels', href: '/held-parcels' } as const;
  const CASES: readonly Case[] = [
    ['not_an_operating_day', 422, 'SERVICE_DATE_NOT_PERMITTED', undefined],
    ['past', 422, 'SERVICE_DATE_NOT_PERMITTED', undefined],
    ['no_change', 409, 'STATE_CONFLICT', undefined],
    ['no_commitment', 409, 'STATE_CONFLICT', undefined],
    ['price_would_change', 409, 'STATE_CONFLICT', undefined],
    ['window_unset', 409, 'STATE_CONFLICT', undefined],
    ['window_invalid', 409, 'STATE_CONFLICT', undefined],
    ['beyond_window', 409, 'STATE_CONFLICT', HELD_LINK],
    ['not_before_dispatch', 409, 'STATE_CONFLICT', undefined],
    ['run_not_draft', 409, 'STATE_CONFLICT', undefined],
    ['held', 409, 'STATE_CONFLICT', HELD_LINK],
    ['held_through', 409, 'STATE_CONFLICT', HELD_LINK],
    ['service_days_unknown', 409, 'STATE_CONFLICT', undefined],
    ['stop_moved', 409, 'STATE_CONFLICT', undefined],
    ['etag_mismatch', 409, 'STATE_CONFLICT', undefined],
    ['reason_party', 400, 'VALIDATION_FAILED', undefined],
  ];

  // Break caught: a refusal told as "could not be moved" with no reason, a rule worded under another, or a next act that is missing: each rule says what it is and where to go, and the move is not done.
  it.each(CASES)(
    'says what %s means, and what to do next, in the dialog',
    async (rule, status, code, link) => {
      const { user } = open(REVISE_WITH_LINKS, {
        [REVISE]: () => refusal(status, code, { rule }),
      });
      await page();
      await fillAsSender(user);
      const dialog = await asking(user);
      await confirm(user, dialog);
      expect(await within(dialog).findByText(COMMITMENT_RULES[rule].text)).toBeVisible();
      expect(within(dialog).queryByText(DIAGNOSTIC)).toBeNull();
      if (link === undefined) {
        expect(within(dialog).queryByRole('link')).toBeNull();
      } else {
        expect(within(dialog).getByRole('link', { name: link.name })).toHaveAttribute(
          'href',
          link.href,
        );
      }
      expect(screen.queryByText(/The order is now promised for/)).toBeNull();
      expect(sent(REVISE)).toHaveLength(1);
      // A price is the one refusal whose next act is an act of this page: for a session that may not ask for it, the words say so (the keys are not those of a day's move).
      if (rule === 'price_would_change') {
        expect(
          within(dialog).getByText(
            cannotText(
              'pricing.reprice.request',
              'ask for an order to be moved to a day that changes its price',
            ),
          ),
        ).toBeVisible();
        expect(
          within(dialog).queryByRole('button', { name: COMMITMENT_WORDS.priceReview.act }),
        ).toBeNull();
      }
      // Only a refusal that says the order changed under the officer's hand reads the history again; every other leaves it as it was read.
      if (rule === 'etag_mismatch' || rule === 'stop_moved') {
        await waitFor(() => {
          expect(sent(LIST)).toHaveLength(2);
        });
      } else {
        expect(sent(LIST)).toHaveLength(1);
      }
    },
  );

  // Break caught: a link to a page the session may not open (the order's page needs the price, the held parcels need the calls), which would lead the officer to a refusal.
  it('offers a link only to a session that may open the page it leads to', async () => {
    for (const [rule, name] of [['beyond_window', 'Open the held parcels']] as const) {
      const { user, unmount } = open(REVISE_KEYS, {
        [REVISE]: () => refusal(409, 'STATE_CONFLICT', { rule }),
      });
      await page();
      await fillAsSender(user);
      const dialog = await asking(user);
      await confirm(user, dialog);
      expect(await within(dialog).findByText(COMMITMENT_RULES[rule].text)).toBeVisible();
      expect(within(dialog).queryByRole('link', { name })).toBeNull();
      unmount();
      api.restore();
    }
    api = installFakeApi({});
  });

  // Break caught: a rule the API adds that this page has no words for hidden, which would tell an officer nothing of why.
  it('tells a rule it has no words for, in sentence case, beside the words of its code, and hides none', async () => {
    const { user } = open(REVISE_KEYS, {
      [REVISE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'a_new_rule_of_the_api' }),
    });
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    expect(await within(dialog).findByText(/Read it again to see where it stands/)).toBeVisible();
    expect(within(dialog).getByText('The rule behind it: A new rule of the api.')).toBeVisible();
  });

  it('does not say a rule it knows in sentence case beside its own words', async () => {
    const { user } = open(REVISE_KEYS, {
      [REVISE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'no_change' }),
    });
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    await within(dialog).findByText(COMMITMENT_RULES.no_change.text);
    expect(within(dialog).queryByText(/The rule behind it/)).toBeNull();
  });

  // Break caught: a refused day left unmarked on the page once the question is closed, so that the officer must remember what was wrong; or one that stays after the day is changed.
  it('marks the day on the form when the day is the one that is refused, until the day is changed', async () => {
    const { user } = open(REVISE_KEYS, {
      [REVISE]: () => refusal(422, 'SERVICE_DATE_NOT_PERMITTED', { rule: 'past' }),
    });
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    await within(dialog).findByText(COMMITMENT_RULES.past.text);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(dayField()).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(COMMITMENT_RULES.past.text)).toBeVisible();
    // The page is told of a day only when the field holds a whole one or is emptied: emptying it is a change of the day.
    await user.clear(dayField());
    expect(screen.queryByText(COMMITMENT_RULES.past.text)).toBeNull();
  });

  // Break caught: a refusal that is not worded for the act (a missing key told as "can't do this", or a missing order as a general failure).
  it('words a missing key, a missing order and a missing reason for the act', async () => {
    const cases = [
      [
        403,
        'PERMISSION_DENIED',
        'Your account can’t move a delivery day. Ask an administrator for access.',
      ],
      [404, 'NOT_FOUND', 'This order could not be found.'],
      [422, 'COMMITMENT_REASON_REQUIRED', 'Choose why the day is moved.'],
    ] as const;
    for (const [status, code, words] of cases) {
      const { user, unmount } = open(REVISE_KEYS, { [REVISE]: () => refusal(status, code) });
      await page();
      await fillAsSender(user);
      const dialog = await asking(user);
      await confirm(user, dialog);
      expect(await within(dialog).findByText(words)).toBeVisible();
      unmount();
      api.restore();
    }
    api = installFakeApi({});
  });

  // Break caught: a fault of the server told as a refusal (the move was not done) when the outcome is not known, which would invite a second move under a new key.
  it('tells a fault of the server as an outcome that is not known, and never as a refusal', async () => {
    const { user } = open(REVISE_KEYS, { [REVISE]: () => refusal(500, 'INTERNAL_ERROR') });
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    expect(
      await within(dialog).findByText(/We could not confirm whether this was done/),
    ).toBeVisible();
    expect(within(dialog).queryByText(DIAGNOSTIC)).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Check the record' })).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  // Break caught: a refused move that blocks the next one (the key held, the form locked), or that sends the old key again.
  it('lets the officer choose another day and ask again, which is a new move under a new key', async () => {
    let posts = 0;
    const { user } = open(REVISE_KEYS, {
      [REVISE]: () => {
        posts += 1;
        return posts === 1
          ? refusal(422, 'SERVICE_DATE_NOT_PERMITTED', { rule: 'not_an_operating_day' })
          : revisedAnswer();
      },
    });
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    await within(dialog).findByText(COMMITMENT_RULES.not_an_operating_day.text);
    await confirm(user, dialog);
    await screen.findByText('The order is now promised for Tue 22 Dec 2026.');
    const [first, second] = sent(REVISE);
    expect(second?.headers.get('Idempotency-Key')).not.toBe(first?.headers.get('Idempotency-Key'));
  });
});

describe('which order the questions are about', () => {
  // Break caught (B10-08): a question that does not say which order it moves the day of, however clear the page behind it: the move is confirmed in the question.
  it('names the order, by its own read, in the question of a move', async () => {
    const { user } = open(REVISE_WITH_LINKS);
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    expect(
      await within(dialog).findByText(`This is about order ${ORDER_CODE_OF_THE_TESTS}.`),
    ).toBeVisible();
    // The facts to be sent are the same four as before: the order is the question's own line.
    expect(
      within(dialog)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toEqual(['Promised now', 'New day', 'Asked by', 'Why']);
  });

  // Break caught (B10-08): the question of one order naming the other, between two orders whose codes differ in one character and whose recipient has one name: direct entry names exactly the order in the address.
  it('names exactly the order whose identifier is in the address, between two orders that differ in one character and have the same recipient', async () => {
    api = installFakeApi(
      commitmentApi(REVISE_WITH_LINKS, {
        [`GET /orders/${SIMILAR_ORDER}/delivery-commitments`]: () => commitmentList(MOVED_ONCE),
        [`GET /orders/${SIMILAR_ORDER}`]: () => orderRead(SIMILAR_ORDER, SIMILAR_ORDER_CODE),
        [ORDER]: () => orderRead(COMMITMENT_ORDER, ORDER_CODE_OF_THE_TESTS),
        [LIST]: () => commitmentList(MOVED_ONCE),
      }),
    );
    const view = renderApp(`/orders/${SIMILAR_ORDER}/delivery-commitment`);
    await page();
    await fillAsSender(view.user);
    const dialog = await asking(view.user);
    expect(
      await within(dialog).findByText(`This is about order ${SIMILAR_ORDER_CODE}.`),
    ).toBeVisible();
    expect(within(dialog).queryByText(new RegExp(ORDER_CODE_OF_THE_TESTS))).toBeNull();
    expect(sent(`POST /orders/${SIMILAR_ORDER}/delivery-commitment`)).toHaveLength(0);
  });

  // Break caught (B10-08): a question that says nothing where it names nobody, or one that names an order for a session whose account was never shown its code.
  it('says that the order’s code is not shown to the account, in the question, for a session that may not read the price', async () => {
    const { user } = open(REVISE_KEYS);
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    expect(
      within(dialog).getByText('The order’s code is not shown to your account.'),
    ).toBeVisible();
    expect(within(dialog).queryByText(/This is about order/)).toBeNull();
  });
});

describe('a move whose answer was lost, sent again after a later move had replaced it', () => {
  // The days of B10-04. Officer A moves Monday to Tuesday and the answer is lost; officer B moves Tuesday to Wednesday; A sends the same request again (the same key, the same body, the version A first read). The API
  // answers with Tuesday's promise as it stands now: replaced. The first move succeeded, and Tuesday is no longer the order's day.
  const REPLAY = json(201, replayOfA(), { ETag: '"c3"' });

  /** The page where A has the lost answer in doubt: the history is Monday's alone until the page reads it again, and then it is the three promises. */
  function inDoubt(
    options: { readonly rereads?: readonly (() => Response | Promise<Response>)[] } = {},
  ) {
    let posts = 0;
    let reads = 0;
    const rereads = options.rereads ?? [() => commitmentList(AFTER_BOTH_MOVES, 'c3')];
    const view = open(
      REVISE_KEYS,
      {
        [REVISE]: () => {
          posts += 1;
          return posts === 1 ? Promise.reject(new TypeError('Failed to fetch')) : REPLAY.clone();
        },
        [LIST]: () => {
          reads += 1;
          if (reads === 1) return commitmentList(MONDAY_ONLY, 'c1');
          const next = rereads[Math.min(reads - 2, rereads.length - 1)];
          if (next === undefined) throw new Error('No read was planned.');
          return next();
        },
      },
      MONDAY_ONLY,
    );
    return { ...view, reads: () => reads, posts: () => posts };
  }
  async function retry(user: UserEvent): Promise<void> {
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    await within(dialog).findByText(/We could not confirm whether this was done/);
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
  }

  // Break caught: a retry that succeeded read as an answer that is not the API's (the judge refused a promise that is replaced already), which leaves the officer's command in doubt for ever, and the way out
  // (a second move) a duplicate of the first.
  it('tells the first move succeeded and was later replaced, reads the days promised, and only then says what the order is promised for', async () => {
    const view = inDoubt();
    await retry(view.user);
    // What was recorded, in the officer's own day, and that a later move replaced it: never "the order is now promised for Tue".
    expect(
      await screen.findByText(
        'Your move to Tue 22 Dec 2026 was recorded: the first request did succeed.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        'A later move has replaced it, so it is not the day the order is promised for now.',
      ),
    ).toBeVisible();
    expect(screen.queryByText(/The order is now promised for/)).toBeNull();
    // The day the order is promised for now is told from the history that was read after the retry: Wednesday.
    expect(await screen.findByText('The order is promised for Wed 23 Dec 2026 now.')).toBeVisible();
    expect(view.reads()).toBe(2);
    const items = Array.from(
      screen.getByRole('list', { name: 'Every promise of the record' }).children,
    ) as HTMLElement[];
    expect(items).toHaveLength(3);
    expect(items.map((item) => item.getAttribute('aria-current'))).toEqual([null, null, 'step']);
    expect(within(nth(items, 0)).getByText('1st promise: Mon 21 Dec 2026')).toBeVisible();
    expect(within(nth(items, 1)).getByText('2nd promise: Tue 22 Dec 2026')).toBeVisible();
    expect(within(nth(items, 2)).getByText('3rd promise: Wed 23 Dec 2026')).toBeVisible();
    expect(
      screen.getByText(/Promised for Wed 23 Dec 2026\. First promised for Mon 21 Dec 2026\./),
    ).toBeVisible();
    // It was the same request, once: one key, one version, one body, and no third send.
    expect(sent(REVISE)).toHaveLength(2);
    const [first, second] = sent(REVISE);
    expect(second?.headers.get('Idempotency-Key')).toBe(first?.headers.get('Idempotency-Key'));
    expect(second?.headers.get('If-Match')).toBe('"c1"');
    expect(first?.headers.get('If-Match')).toBe('"c1"');
    expect(await second?.clone().json()).toEqual(await first?.clone().json());
    // The move that was done is not offered again as the order's way on: the form is back, empty.
    expect(dayField()).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Move the day' })).toBeVisible();
  });

  // Break caught: the day stated before the history was read again (the page's own history still says Monday), or the form to move the day left under a history that is not known to be current.
  it('says no day, offers no move and shows no history while the days promised are being read again', async () => {
    let release: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const view = inDoubt({ rereads: [() => pending] });
    await retry(view.user);
    expect(
      await screen.findByText(
        'Your move to Tue 22 Dec 2026 was recorded: the first request did succeed.',
      ),
    ).toBeVisible();
    expect(screen.getByText('Reading the days promised…')).toBeVisible();
    expect(screen.queryByText(/Promised for/)).toBeNull();
    expect(screen.queryByText(/The order is promised for/)).toBeNull();
    expect(screen.queryByRole('list', { name: 'Every promise of the record' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Move the day' })).toBeNull();
    expect(screen.queryByRole('group', { name: /The new day/ })).toBeNull();
    release(commitmentList(AFTER_BOTH_MOVES, 'c3'));
    expect(await screen.findByText('The order is promised for Wed 23 Dec 2026 now.')).toBeVisible();
    expect(sent(REVISE)).toHaveLength(2);
  });

  // Break caught: a failed read that states the stale day, offers the move again (a second move on a history nobody has read), or has no way to read again.
  it('offers a read again and nothing else when that read fails, states no day, and recovers when it is read', async () => {
    const view = inDoubt({
      rereads: [() => refusal(500, 'INTERNAL_ERROR'), () => commitmentList(AFTER_BOTH_MOVES, 'c3')],
    });
    await retry(view.user);
    expect(
      await screen.findByText(
        'The days promised could not be read just now, so the day the order is promised for now is not shown. Nothing was sent again.',
      ),
    ).toBeVisible();
    // The recorded move is still told as it was, and no day is stated: not Monday (the stale history), not Tuesday (the replaced move), not Wednesday (not read).
    expect(
      screen.getByText('Your move to Tue 22 Dec 2026 was recorded: the first request did succeed.'),
    ).toBeVisible();
    expect(screen.queryByText(/Promised for/)).toBeNull();
    expect(screen.queryByText(/The order is promised for/)).toBeNull();
    expect(screen.queryByText('In force')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Every promise of the record' })).toBeNull();
    // No way to move a day from this state: no form, no button, no dialog; and one way on only: the read.
    expect(screen.queryByRole('button', { name: 'Move the day' })).toBeNull();
    expect(screen.queryByRole('group', { name: /The new day/ })).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Read the days again' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(sent(REVISE)).toHaveLength(2);

    await view.user.click(screen.getByRole('button', { name: 'Read the days again' }));
    expect(await screen.findByText('The order is promised for Wed 23 Dec 2026 now.')).toBeVisible();
    expect(view.reads()).toBe(3);
    expect(
      Array.from(screen.getByRole('list', { name: 'Every promise of the record' }).children),
    ).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Move the day' })).toBeVisible();
    // Reading was all that was done: nothing was sent again.
    expect(sent(REVISE)).toHaveLength(2);
  });

  // Break caught: a replay that is still the order's day told as a replaced one (the old, common path), which would send the officer to read a history for nothing.
  it('keeps telling a retry that is still the order’s day as it did: the order is now promised for it', async () => {
    let posts = 0;
    const { user } = open(REVISE_KEYS, {
      [REVISE]: () => {
        posts += 1;
        return posts === 1 ? Promise.reject(new TypeError('Failed to fetch')) : revisedAnswer();
      },
    });
    await retry(user);
    expect(await screen.findByText('The order is now promised for Tue 22 Dec 2026.')).toBeVisible();
    expect(screen.queryByText(/was recorded: the first request did succeed/)).toBeNull();
  });
});

describe('a day that changes the price, asked for as a change of price', () => {
  // The finding of B10-02: a day that adds or removes the corridor's off-day fee is refused by the revision (`price_would_change`) and was referred to the order's page, whose form of a change of terms asks for an
  // address only. The page now asks for the day through the same request and the same checker: an explicit review, the order's own version, a required note, and a senior officer who decides.
  const PRICE_REFUSED = () =>
    refusal(409, 'STATE_CONFLICT', {
      rule: 'price_would_change',
      next_action: 'REQUEST_REPRICING',
    });
  const ASK = COMMITMENT_WORDS.priceReview;
  const review = () => screen.findByRole('alertdialog', { name: ASK.title });

  /** A session that may ask: the page reads the order that names it and the version the request is made on. */
  function openToAsk(handlers: Record<string, Handler> = {}, keys: readonly string[] = ASK_KEYS) {
    return open(keys, { [REVISE]: PRICE_REFUSED, [TERMS]: () => termsChangeAnswer(), ...handlers });
  }
  /** The officer moves the day to the 22nd as the sender, is refused for the price, and asks for the change. */
  async function toTheReview(user: UserEvent): Promise<HTMLElement> {
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    await within(dialog).findByText(COMMITMENT_RULES.price_would_change.text);
    await user.click(within(dialog).getByRole('button', { name: ASK.act }));
    return review();
  }
  const noteField = (dialog: HTMLElement) =>
    within(dialog).getByLabelText(new RegExp(ASK.noteLabel));
  const askForIt = (user: UserEvent, dialog: HTMLElement) =>
    user.click(within(dialog).getByRole('button', { name: ASK.confirm }));

  // Break caught: a refusal for the price that leads nowhere (or to the order's page, whose only form asks for an address), so that an officer who can see the day is wanted has no way to ask for it.
  it('offers the change of price beside the refusal for the price, to a session that may ask for it, and moves nothing', async () => {
    const { user } = openToAsk();
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    expect(await within(dialog).findByText(COMMITMENT_RULES.price_would_change.text)).toBeVisible();
    expect(within(dialog).getByRole('button', { name: ASK.act })).toBeVisible();
    // The order's page is not the way: it asks for an address.
    expect(within(dialog).queryByRole('link', { name: /order/i })).toBeNull();
    expect(sent(REVISE)).toHaveLength(1);
    expect(sent(TERMS)).toHaveLength(0);
  });

  // Break caught: a button for a session that cannot ask (the server would refuse it after the officer had written a note), or a dead end that does not say who can.
  it('tells a session that may not ask what its account cannot do, and offers no button', async () => {
    for (const keys of [
      REVISE_WITH_LINKS,
      // The price key alone is not enough: the request is also behind the order's items and repricing.
      [...REVISE_WITH_LINKS, 'hub.intake.itemize'],
      [...REVISE_WITH_LINKS, 'pricing.reprice.request'],
      // Nor are the two without the price: the order's version is read under it.
      [...REVISE_KEYS, 'hub.intake.itemize', 'pricing.reprice.request'],
    ]) {
      const { user, unmount } = openToAsk({}, keys);
      await page();
      await fillAsSender(user);
      const dialog = await asking(user);
      await confirm(user, dialog);
      await within(dialog).findByText(COMMITMENT_RULES.price_would_change.text);
      expect(within(dialog).queryByRole('button', { name: ASK.act })).toBeNull();
      expect(
        within(dialog).getByText(
          cannotText(
            'pricing.reprice.request',
            'ask for an order to be moved to a day that changes its price',
          ),
        ),
      ).toBeVisible();
      unmount();
      api.restore();
    }
    api = installFakeApi({});
  });

  // Break caught: a review that does not say which order, which days, who asked and why before a request is made, or that asks for no note, or that does not say a senior officer decides and nothing changes until then.
  it('opens a review that names the order, the day now and the new day, who asked and why, asks for a note, and says a senior officer decides', async () => {
    const { user } = openToAsk();
    const dialog = await toTheReview(user);
    // The question says which order it is about, from the order's own read, before anything else.
    expect(
      await within(dialog).findByText(`This is about order ${ORDER_CODE_OF_THE_TESTS}.`),
    ).toBeVisible();
    expect(
      within(dialog)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toEqual(['Promised now', 'New day', 'Asked by', 'Why the day is moved']);
    expect(
      within(dialog)
        .getAllByRole('definition')
        .map((fact) => fact.textContent),
    ).toEqual([
      'Mon 21 Dec 2026',
      'Tue 22 Dec 2026',
      'The sender',
      'The sender scheduled another day',
    ]);
    for (const paragraph of ASK.consequence)
      expect(within(dialog).getByText(paragraph)).toBeVisible();
    expect(noteField(dialog)).toBeRequired();
    expect(noteField(dialog)).toHaveValue('');
    // The move dialog is gone: the officer is at a question of one act.
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    expect(sent(TERMS)).toHaveLength(0);
  });

  // Break caught: a request sent with no note (the server's refusal is the only word the officer has), or a note that is blanks.
  it('asks for a note and sends nothing until there is one', async () => {
    const { user } = openToAsk();
    const dialog = await toTheReview(user);
    await askForIt(user, dialog);
    expect(await within(dialog).findByText(ASK.noteRequired)).toBeVisible();
    await user.type(noteField(dialog), '   ');
    await askForIt(user, dialog);
    expect(within(dialog).getByText(ASK.noteRequired)).toBeVisible();
    expect(sent(TERMS)).toHaveLength(0);
  });

  // Break caught: the request made on the version of the list of promises (a version of another thing), on a version of the order read before the review was opened, with an address (a fake one), without the party
  // and the reason, or without a fresh key.
  it('asks for the day on the order’s own version read when the review opened, with the day, who asked, why and the note, and no address', async () => {
    let orderReads = 0;
    const { user } = openToAsk({
      [ORDER]: () => {
        orderReads += 1;
        return orderRead(
          COMMITMENT_ORDER,
          ORDER_CODE_OF_THE_TESTS,
          orderReads === 1 ? ORDER_VERSION : NEXT_ORDER_VERSION,
        );
      },
    });
    const dialog = await toTheReview(user);
    // The review read the order again when it opened: the version is the second read's, which the page now holds.
    await waitFor(() => {
      expect(orderReads).toBe(2);
    });
    await user.type(noteField(dialog), 'The recipient will be away on Monday');
    await askForIt(user, dialog);
    await waitFor(() => {
      expect(sent(TERMS)).toHaveLength(1);
    });
    const request = sent(TERMS)[0];
    expect(request?.headers.get('If-Match')).toBe(`"${NEXT_ORDER_VERSION}"`);
    expect(request?.headers.get('If-Match')).not.toBe(`"${LIST_VERSION}"`);
    expect(request?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
    expect(await bodyOf(TERMS)).toEqual({
      committed_date: '2026-12-22',
      requested_by_party: 'SENDER',
      change_reason_code: 'SENDER_SCHEDULED',
      note: 'The recipient will be away on Monday',
    });
    expect(await bodyOf(TERMS)).not.toHaveProperty('location');
  });

  // Break caught: the answer drawn as a day that was moved (the page's history changed, or the day called the order's), a price worked out by the page, or no way to the checker's page for a session that may open it.
  it('tells what the answer carries, as the server gave it, and moves nothing: the days promised stay as they were', async () => {
    const { user } = openToAsk();
    const dialog = await toTheReview(user);
    await user.type(noteField(dialog), 'The recipient will be away on Monday');
    await askForIt(user, dialog);
    expect(await screen.findByText(ASK.asked.lead)).toBeVisible();
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    const facts = (label: string) =>
      within(screen.getAllByText(label, { selector: 'dt' })[0]?.closest('div') as HTMLElement);
    expect(facts(ASK.asked.facts.newDay).getByText('Tue 22 Dec 2026')).toBeVisible();
    expect(facts(ASK.asked.facts.priceNow).getByText('GH₵35.00')).toBeVisible();
    expect(facts(ASK.asked.facts.priceAfter).getByText('GH₵80.00')).toBeVisible();
    expect(facts(ASK.asked.facts.difference).getByText('GH₵45.00 more')).toBeVisible();
    expect(
      facts(ASK.asked.facts.payAfter).getByText(
        'The sender pays GH₵0.00 and the recipient pays GH₵80.00.',
      ),
    ).toBeVisible();
    expect(
      facts(ASK.asked.facts.told).getByText(/each person whose own share changes is told/),
    ).toBeVisible();
    // The checker's page, for a session that may open it: this one holds no key of the changes of terms.
    expect(screen.queryByRole('link', { name: ASK.asked.open })).toBeNull();
    expect(screen.getByText(ASK.asked.findIt)).toBeVisible();
    // Nothing was moved: the history is as it was read, the order's day is still the one it had, and nothing was said done.
    expect(sent(LIST)).toHaveLength(1);
    expect(screen.queryByText(/The order is now promised for/)).toBeNull();
    expect(screen.getByText(/Promised for Mon 21 Dec 2026/)).toBeVisible();
    // The form is empty, to be filled for another move.
    expect(dayField()).toHaveValue('');
  });

  it('links the request to the checker’s page, for a session that may open it', async () => {
    const { user } = openToAsk({}, [...ASK_KEYS, 'pricing.correction.create']);
    const dialog = await toTheReview(user);
    await user.type(noteField(dialog), 'A reason');
    await askForIt(user, dialog);
    const link = await screen.findByRole('link', { name: ASK.asked.open });
    // The change's own address, from the answer the API gave (the id is the captured answer's, never written here).
    expect(link).toHaveAttribute(
      'href',
      `/order-terms-changes/${String((termsChangeBody() as Record<string, unknown>).id)}`,
    );
    expect(screen.queryByText(ASK.asked.findIt)).toBeNull();
  });

  // Break caught: a move back to the batch day (a credit) told as a charge, or sent as a different kind of request than a premium day: the request is the same, and the sign of the difference is the server's.
  it('asks for a move back to the batch day by the same request, and tells its difference as a credit', async () => {
    const { user } = openToAsk({
      [TERMS]: () => json(201, creditBody(COMMITMENT_ORDER, '2026-12-22'), { ETag: '"t2"' }),
    });
    const dialog = await toTheReview(user);
    await user.type(noteField(dialog), 'Back to the batch day');
    await askForIt(user, dialog);
    expect(await screen.findByText('GH₵45.00 less')).toBeVisible();
    expect(await bodyOf(TERMS)).toEqual({
      committed_date: '2026-12-22',
      requested_by_party: 'SENDER',
      change_reason_code: 'SENDER_SCHEDULED',
      note: 'Back to the batch day',
    });
  });

  // Break caught: an act that changes the day or the price when it was refused or cancelled, or a cancel that sends the request anyway or loses what the officer chose.
  it('changes nothing when it is cancelled, and keeps what was chosen', async () => {
    const { user } = openToAsk();
    const dialog = await toTheReview(user);
    await user.type(noteField(dialog), 'A reason');
    await user.click(within(dialog).getByRole('button', { name: ASK.cancel }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(sent(TERMS)).toHaveLength(0);
    expect(dayField()).toHaveValue('22/12/2026');
    expect(screen.getByRole('radio', { name: 'The sender' })).toBeChecked();
    expect(reasonField()).toHaveValue('SENDER_SCHEDULED');
    expect(sent(LIST)).toHaveLength(1);
  });

  // Break caught: a stale order (the version the review read is not the server's now) that is sent again as it was, or that loses the officer's note; or one that reads again only when a button is pressed.
  it('tells a stale order as it is, reads the order again at once, keeps the note, and asks the next time on the new version and a new key', async () => {
    let posts = 0;
    let orderReads = 0;
    const { user } = openToAsk({
      [ORDER]: () => {
        orderReads += 1;
        return orderRead(
          COMMITMENT_ORDER,
          ORDER_CODE_OF_THE_TESTS,
          orderReads <= 2 ? ORDER_VERSION : NEXT_ORDER_VERSION,
        );
      },
      [TERMS]: () => {
        posts += 1;
        return posts === 1
          ? refusal(409, 'STATE_CONFLICT', { rule: 'stale' })
          : termsChangeAnswer();
      },
    });
    const dialog = await toTheReview(user);
    await user.type(noteField(dialog), 'The recipient will be away on Monday');
    await askForIt(user, dialog);
    expect(await within(dialog).findByText(DAY_PRICE_RULES.stale)).toBeVisible();
    // The order is read again without a press, and the note is where the officer left it.
    await waitFor(() => {
      expect(orderReads).toBe(3);
    });
    expect(noteField(dialog)).toHaveValue('The recipient will be away on Monday');
    expect(screen.queryByText(ASK.asked.lead)).toBeNull();
    // The way out of the refusal is the record, as for a move; what was written is kept all through.
    await user.click(within(dialog).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(orderReads).toBe(4);
    });
    expect(noteField(dialog)).toHaveValue('The recipient will be away on Monday');
    await askForIt(user, await review());
    expect(await screen.findByText(ASK.asked.lead)).toBeVisible();
    const [first, second] = sent(TERMS);
    expect(first?.headers.get('If-Match')).toBe(`"${ORDER_VERSION}"`);
    expect(second?.headers.get('If-Match')).toBe(`"${NEXT_ORDER_VERSION}"`);
    expect(second?.headers.get('Idempotency-Key')).not.toBe(first?.headers.get('Idempotency-Key'));
    expect(await second?.clone().json()).toEqual(await first?.clone().json());
  });

  // Break caught: a lost answer that is a second request (a new key, another body or another version), which would leave two requests waiting for one day.
  it('is sent again unchanged under the same key after a lost answer, and asks once', async () => {
    let posts = 0;
    const { user } = openToAsk({
      [TERMS]: () => {
        posts += 1;
        return posts === 1 ? Promise.reject(new TypeError('Failed to fetch')) : termsChangeAnswer();
      },
    });
    const dialog = await toTheReview(user);
    await user.type(noteField(dialog), 'A reason');
    await askForIt(user, dialog);
    expect(
      await within(dialog).findByText(/We could not confirm whether this was done/),
    ).toBeVisible();
    // The note cannot be changed while the outcome is in doubt: what a retry sends is what was sent.
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(ASK.asked.lead)).toBeVisible();
    const [first, second] = sent(TERMS);
    expect(second?.headers.get('Idempotency-Key')).toBe(first?.headers.get('Idempotency-Key'));
    expect(second?.headers.get('If-Match')).toBe(first?.headers.get('If-Match'));
    expect(await second?.clone().json()).toEqual(await first?.clone().json());
  });

  // Break caught: a refusal of the request told in the words of an address (the table of the orders speaks of "another address"), or a rule nobody wrote words for hidden.
  it.each(Object.entries(DAY_PRICE_RULES).filter(([rule]) => rule !== 'stale'))(
    'tells %s as it is for a day, with nothing asked for',
    async (rule, words) => {
      const { user } = openToAsk({
        [TERMS]: () => refusal(409, 'STATE_CONFLICT', { rule }),
      });
      const dialog = await toTheReview(user);
      await user.type(noteField(dialog), 'A reason');
      await askForIt(user, dialog);
      expect(await within(dialog).findByText(words)).toBeVisible();
      // What the refusal says is about a day: no word of an address is in what it says (the note's own help is not a refusal).
      const said = within(dialog)
        .getAllByRole('alert')
        .map((alert) => alert.textContent)
        .join(' ');
      expect(said).not.toMatch(/address/i);
      expect(sent(TERMS)).toHaveLength(1);
      expect(screen.queryByText(ASK.asked.lead)).toBeNull();
    },
  );

  it('tells a rule it has no words for in sentence case beside the words of its code, and hides none', async () => {
    const { user } = openToAsk({
      [TERMS]: () => refusal(409, 'STATE_CONFLICT', { rule: 'a_new_rule_of_the_api' }),
    });
    const dialog = await toTheReview(user);
    await user.type(noteField(dialog), 'A reason');
    await askForIt(user, dialog);
    expect(await within(dialog).findByText(/Nothing was asked for/)).toBeVisible();
    expect(within(dialog).getByText('The rule behind it: A new rule of the api.')).toBeVisible();
  });

  // Break caught: a note the API refused told as a failure of the whole request, or told in the words of an address, or left unmarked on its field.
  it('marks the note when the server refuses it, in the words of the note', async () => {
    const { user } = openToAsk({
      [TERMS]: () =>
        json(400, {
          code: 'VALIDATION_FAILED',
          message: 'Diagnostic text that must never reach a screen.',
          details: { violations: [{ in: 'body', pointer: '/note', rule: 'phone_number' }] },
        }),
    });
    const dialog = await toTheReview(user);
    await user.type(noteField(dialog), 'Ring 0241234567');
    await askForIt(user, dialog);
    expect((await within(dialog).findAllByText(ASK.noteRefused)).length).toBeGreaterThan(0);
    expect(noteField(dialog)).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).queryByText(DIAGNOSTIC)).toBeNull();
  });

  // Break caught: a request sent on the version the page had before the review read the order again (the read that the review made when it opened is still on its way), which the server then refuses as stale.
  it('sends nothing while the order is being read as the review opens, and goes on the version of that read once it arrives', async () => {
    let orderReads = 0;
    let release: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { user } = openToAsk({
      [ORDER]: () => {
        orderReads += 1;
        return orderReads === 2
          ? pending
          : orderRead(COMMITMENT_ORDER, ORDER_CODE_OF_THE_TESTS, ORDER_VERSION);
      },
    });
    const dialog = await toTheReview(user);
    await waitFor(() => {
      expect(orderReads).toBe(2);
    });
    expect(within(dialog).getByText(ASK.readingOrder)).toBeVisible();
    await user.type(noteField(dialog), 'A reason');
    await askForIt(user, dialog);
    expect(sent(TERMS)).toHaveLength(0);
    release(orderRead(COMMITMENT_ORDER, ORDER_CODE_OF_THE_TESTS, NEXT_ORDER_VERSION));
    await waitFor(() => {
      expect(within(dialog).queryByText(ASK.readingOrder)).toBeNull();
    });
    await askForIt(user, dialog);
    expect(await screen.findByText(ASK.asked.lead)).toBeVisible();
    expect(sent(TERMS)).toHaveLength(1);
    expect(sent(TERMS)[0]?.headers.get('If-Match')).toBe(`"${NEXT_ORDER_VERSION}"`);
  });

  // Break caught: a request sent without the order's version (the read failed or is on its way), or a failed read of the order with no way to read it again.
  it('asks for nothing while the order is not read, and says so, with a way to read it again', async () => {
    let orderReads = 0;
    const { user } = openToAsk({
      [ORDER]: () => {
        orderReads += 1;
        return orderReads === 1
          ? orderRead(COMMITMENT_ORDER)
          : orderReads === 2
            ? refusal(500, 'INTERNAL_ERROR')
            : orderRead(COMMITMENT_ORDER, ORDER_CODE_OF_THE_TESTS, NEXT_ORDER_VERSION);
      },
    });
    const dialog = await toTheReview(user);
    expect(await within(dialog).findByText(ASK.orderRefused)).toBeVisible();
    await user.type(noteField(dialog), 'A reason');
    await askForIt(user, dialog);
    expect(sent(TERMS)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: ASK.readOrderAgain }));
    await waitFor(() => {
      expect(orderReads).toBe(3);
    });
    await waitFor(() => {
      expect(within(dialog).queryByText(ASK.orderRefused)).toBeNull();
    });
    await askForIt(user, dialog);
    expect(await screen.findByText(ASK.asked.lead)).toBeVisible();
    expect(sent(TERMS)[0]?.headers.get('If-Match')).toBe(`"${NEXT_ORDER_VERSION}"`);
  });

  // Break caught: a request for a session that holds the keys but whose seat is another hub told as a day that failed, or a missing key told in the words of an address.
  it('tells a refusal of authority in the words of the day', async () => {
    const { user } = openToAsk({
      [TERMS]: () => refusal(403, 'PERMISSION_DENIED'),
    });
    const dialog = await toTheReview(user);
    await user.type(noteField(dialog), 'A reason');
    await askForIt(user, dialog);
    expect(
      await within(dialog).findByText(
        cannotText(
          'pricing.reprice.request',
          'ask for an order to be moved to a day that changes its price',
        ),
      ),
    ).toBeVisible();
  });

  // The review of Batch 11, finding D: the officer who asks for a day that raises a payer's share is told, once the request is made, what the senior officer who decides will need, from the two figures of the
  // answer. The sender's consent is entered by the one who decides, and the recipient's own agreement is a record of a call: this page records neither and works out nothing.
  describe('what the senior officer will need (finding D)', () => {
    const NEEDS = ORDERS_WORDS.terms.needs;
    const answerWith = (
      previous: { sender_minor: number; recipient_minor: number },
      proposed: { sender_minor: number; recipient_minor: number },
    ) => ({
      [TERMS]: () =>
        json(
          201,
          termsChangeWithShares(
            termsChangeBody(COMMITMENT_ORDER, '2026-12-22'),
            previous,
            proposed,
          ),
          { ETag: '"t1"' },
        ),
    });
    async function asks(user: UserEvent): Promise<void> {
      const dialog = await toTheReview(user);
      await user.type(noteField(dialog), 'The recipient will be away on Monday');
      await askForIt(user, dialog);
      expect(await screen.findByText(ASK.asked.lead)).toBeVisible();
    }

    // Break caught: a request that raises the sender's share made without a word of the consent the senior officer will ask for, so that the officer meets the refusal at the other end of the queue.
    it('says the sender’s consent is needed when the answer says the sender’s own share goes up', async () => {
      const { user } = openToAsk(
        answerWith(
          { sender_minor: 3500, recipient_minor: 0 },
          { sender_minor: 8000, recipient_minor: 0 },
        ),
      );
      await asks(user);
      expect(screen.getByText(NEEDS.sender)).toBeVisible();
      expect(screen.queryByText(NEEDS.recipient)).toBeNull();
    });

    // Break caught: the recipient's agreement left unsaid (it is the one a senior officer cannot give), or said to be recorded by the officer who asks.
    it('says the recipient’s own agreement is needed when the answer says the recipient’s share goes up, as the answer of the API says it', async () => {
      const { user } = openToAsk();
      await asks(user);
      expect(screen.getByText(NEEDS.recipient)).toBeVisible();
      expect(screen.queryByText(NEEDS.sender)).toBeNull();
      // This page only says it: nothing here records it, and the way to the call that does is the checker's refusal's and not this answer's.
      expect(screen.queryByRole('link', { name: ORDERS_WORDS.terms.agreement.open })).toBeNull();
    });

    it('says both when both shares go up', async () => {
      const { user } = openToAsk(
        answerWith(
          { sender_minor: 1000, recipient_minor: 2500 },
          { sender_minor: 3000, recipient_minor: 5000 },
        ),
      );
      await asks(user);
      expect(screen.getByText(NEEDS.sender)).toBeVisible();
      expect(screen.getByText(NEEDS.recipient)).toBeVisible();
    });

    // Break caught: a credit (a share that goes down) told as needing a consent or an agreement.
    it('says nothing is needed when no share goes up', async () => {
      const { user } = openToAsk({
        [TERMS]: () => json(201, creditBody(COMMITMENT_ORDER, '2026-12-22'), { ETag: '"t2"' }),
      });
      await asks(user);
      expect(screen.queryByText(NEEDS.sender)).toBeNull();
      expect(screen.queryByText(NEEDS.recipient)).toBeNull();
    });

    // Break caught: the proposed share worded as agreed to or charged, to the officer who asked.
    it('words the share as proposed, and never as agreed to or charged', async () => {
      const { user } = openToAsk(
        answerWith(
          { sender_minor: 3500, recipient_minor: 0 },
          { sender_minor: 8000, recipient_minor: 0 },
        ),
      );
      await asks(user);
      expect(document.body.textContent).not.toMatch(
        /\bagrees?\b|\bis charged\b|\bwill be charged\b/i,
      );
    });
  });
});

describe('the answers of the act are the API’s', () => {
  // Break caught: an answer that is not a revision reported as a move that was done.
  it('does not report a move done on an answer that is not a revision, and tells the outcome as not known', async () => {
    const { user } = open(REVISE_KEYS, {
      [REVISE]: () =>
        new Response(JSON.stringify({ done: true }), {
          status: 201,
          headers: { 'Content-Type': 'application/json', ...etag('x') },
        }),
    });
    await page();
    await fillAsSender(user);
    const dialog = await asking(user);
    await confirm(user, dialog);
    expect(
      await within(dialog).findByText(/We could not confirm whether this was done/),
    ).toBeVisible();
    expect(screen.queryByText(/The order is now promised for/)).toBeNull();
  });
});
