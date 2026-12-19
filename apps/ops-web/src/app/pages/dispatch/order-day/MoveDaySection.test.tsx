import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import {
  COMMITMENT_ORDER,
  LIST_VERSION,
  MOVED_ONCE,
  NEXT_LIST_VERSION,
  REVISE_KEYS,
  REVISE_WITH_LINKS,
  commitmentApi,
  commitmentList,
  promise,
  revisedAnswer,
} from '../../../../test-support/commitment-fixture';
import { installFakeApi, type FakeApi, type Handler } from '../../../../test-support/fake-api';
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
import { COMMITMENT_RULES } from '../../../../platform/problem/commitment-copy';

/**
 * Moving the day of an order on a request (`reviseDeliveryCommitment`; SLICE-002, E5, R8): the form (a day, who asked, why: a reason only of the one who asked, nothing chosen for the officer), the
 * question that states what moving the day does, **one request under the version of the list that was read and a key**, a lost answer sent again unchanged, a stale version read again with what the officer
 * chose kept, **a refusal told with what to do next** and a link where there is one the session may follow, and what is read again after a move. The read of the history is `DeliveryCommitmentPage.test.tsx`.
 */
const LIST = `GET /orders/${COMMITMENT_ORDER}/delivery-commitments`;
const REVISE = `POST /orders/${COMMITMENT_ORDER}/delivery-commitment`;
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
  api = installFakeApi(commitmentApi(keys, { [LIST]: () => commitmentList(items), ...handlers }));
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
      await screen.findByText('Promised for Tue 22 Dec 2026. First promised for Fri 18 Dec 2026.'),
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
  const ORDER_LINK = { name: 'Open the order', href: `/orders/${COMMITMENT_ORDER}` } as const;
  const HELD_LINK = { name: 'Open the held parcels', href: '/held-parcels' } as const;
  const CASES: readonly Case[] = [
    ['not_an_operating_day', 422, 'SERVICE_DATE_NOT_PERMITTED', undefined],
    ['past', 422, 'SERVICE_DATE_NOT_PERMITTED', undefined],
    ['no_change', 409, 'STATE_CONFLICT', undefined],
    ['no_commitment', 409, 'STATE_CONFLICT', undefined],
    ['price_would_change', 409, 'STATE_CONFLICT', ORDER_LINK],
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
    for (const [rule, name] of [
      ['price_would_change', 'Open the order'],
      ['beyond_window', 'Open the held parcels'],
    ] as const) {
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
