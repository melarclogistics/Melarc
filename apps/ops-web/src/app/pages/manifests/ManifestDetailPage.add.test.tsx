import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { byHand } from '../../../test-support/by-hand';
import { errorResponse, json } from '../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import {
  ADD,
  addSection,
  answer,
  api,
  bodyOf,
  box,
  draft,
  EDITOR,
  FIVE,
  FIVE_ID,
  FOUR,
  FOUR_ID,
  KEY,
  MANIFEST_ID,
  open,
  OVERDUE,
  OVERDUE_ID,
  page,
  POOL,
  poolReads,
  READ,
  ready,
  RIDER_ID,
  rowOf,
  sent,
  stopFixture,
  STOP_FIVE_ID,
  STOP_FOUR_ID,
  withAdded,
  YESTERDAY,
} from '../../../test-support/manifest-edit-harness';
import { summaryFixture } from '../../../test-support/manifest-fixture';
import { narrowRoom, restoreRoom } from '../../../test-support/narrow-room';
import { PICKUP_HUB_ID } from '../../../test-support/pickup-fixture';
import { refusal } from '../../../test-support/staff-api';
import { STOPS_WORDS } from '../../../platform/problem/manifest-copy';

/**
 * Adding requests to a draft pickup run (`addPickupStops`; R14, `AC-SLICE-002-30`): the pool of the draft's hub, chosen from in the order the requests are to follow the last stop, the reason of each carried-over
 * request, and a list the server refuses whole, at the places it names, with the choice kept. A stale version re-reads the run and the pool and **replays nothing**; a lost answer is tried again as the same request.
 */
const AFTER = (...added: readonly { request: string; stop: string }[]) => withAdded(added);
const ONE_ADDED = [{ request: FOUR_ID, stop: STOP_FOUR_ID }] as const;
const RIDER_DRAFT = { assigned_rider_id: RIDER_ID, assigned_at: '2026-11-03T08:00:00Z' } as const;
const ADD_BUTTON = 'Add to the pickup run';

afterEach(() => {
  expect(api().unhandled).toEqual([]);
  api().restore();
  restoreRoom();
});

const addButton = () => screen.getByRole('button', { name: ADD_BUTTON });
const listed = (section: HTMLElement) =>
  within(within(section).getByRole('list', { name: STOPS_WORDS.add.listLabel })).getAllByRole(
    'listitem',
  );

/** The nth request of the review, in the order they are to be added. */
const itemAt = (section: HTMLElement, index: number): HTMLElement => {
  const found = listed(section)[index];
  if (found === undefined) throw new Error(`the review has no request at ${String(index)}`);
  return found;
};

/** A run read once, and read again as a run that is not the one the page holds (so that a second read is seen). */
function counted(first = draft()) {
  const state = { reads: 0 };
  const read = () => {
    state.reads += 1;
    return state.reads === 1
      ? answer(first, 'v1')
      : answer(draft({ state: 'CANCELLED' }), 'v-not-this');
  };
  return { state, read };
}

describe('who is offered it, and when', () => {
  // Break caught: the pool asked for without what makes it the pool, for another hub's, or the section drawn with no words of what it holds.
  it('shows a draft’s pool to a holder of the key: the confirmed requests of its hub that no pickup run holds', async () => {
    open();
    await ready();
    const section = await addSection();

    expect(
      await within(section).findByRole('table', { name: /Confirmed pickups waiting/ }),
    ).toBeVisible();
    const query = poolReads()[0];
    expect(query?.get('state')).toBe('CONFIRMED');
    expect(query?.get('manifested')).toBe('false');
    expect(query?.get('hub_id')).toBe(PICKUP_HUB_ID);
    expect([...(query?.keys() ?? [])].toSorted()).toEqual(['hub_id', 'manifested', 'state']);
    expect(
      within(section).getByText(/confirmed pickups of Accra Central that no pickup run holds/),
    ).toBeVisible();
    expect(
      within(section).getByText(
        'This pickup run holds 3 of at most 64 requests, so 61 more can be added.',
      ),
    ).toBeVisible();
  });

  // Break caught: the section drawn for a session that cannot add (a promise of a control it has not), or for a run that has gone out.
  it.each([
    ['a session without the key', ['pickup.read'], draft()],
    ['a dispatched run', EDITOR, draft({ state: 'DISPATCHED', assigned_rider_id: RIDER_ID })],
    ['a run in progress', EDITOR, draft({ state: 'IN_PROGRESS', assigned_rider_id: RIDER_ID })],
    ['a cancelled run', EDITOR, draft({ state: 'CANCELLED' })],
  ])(
    'offers nothing for %s, asks for no pool, and promises no control',
    async (_name, keys, manifest) => {
      open({
        keys,
        read: () => answer(manifest),
        handlers: { 'GET /run-custody-handovers': () => page([]) },
      });
      await ready();

      expect(screen.queryByRole('region', { name: 'Add requests' })).toBeNull();
      expect(screen.queryByRole('button', { name: ADD_BUTTON })).toBeNull();
      expect(poolReads()).toHaveLength(0);
      expect(document.body.textContent).not.toMatch(/add requests|add to the pickup run/i);
    },
  );

  // Break caught: a draft whose day has passed offered a pool to add from (the API refuses it, and the officer has chosen for nothing).
  it('gains nothing on a day that has passed: it says so, asks for no pool and offers no act', async () => {
    open({ read: () => answer(draft({ service_date: YESTERDAY })) });
    await ready();
    const section = await addSection();

    expect(within(section).getByText(STOPS_WORDS.add.pastDay)).toBeVisible();
    expect(screen.queryByRole('button', { name: ADD_BUTTON })).toBeNull();
    expect(poolReads()).toHaveLength(0);
  });
});

describe('adding', () => {
  // Break caught: a request sent with a sequence, a rider or a state of the page's own, without the version read or a key, or the run read again after the act.
  it('sends one request under the version read and a key, keeps the answer as the run, and reads the pool again', async () => {
    const { state, read } = counted();
    const { user } = open({ read, handlers: { [ADD]: () => answer(AFTER(...ONE_ADDED), 'v2') } });
    await ready();
    await user.click(await box('ACC-PR-4VA9B7'));
    const before = poolReads().length;

    await user.click(addButton());

    await waitFor(() => {
      expect(sent(ADD)).toHaveLength(1);
    });
    const post = sent(ADD)[0];
    expect(post?.headers.get('If-Match')).toBe('"v1"');
    expect(post?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(await bodyOf(ADD)).toEqual({ pickup_request_ids: [FOUR_ID] });
    expect(await screen.findByText('1 request is added after the last stop.')).toBeVisible();
    expect(within(await rowOf('ACC-PR-4VA9B7')).getByText('Fourth Sender')).toBeVisible();
    expect(state.reads).toBe(1);
    await waitFor(() => {
      expect(poolReads().length).toBeGreaterThan(before);
    });
    // Nothing is said of a rider that the answer does not show, and none is assigned.
    expect(screen.getByText('1 request is added after the last stop.').textContent).not.toMatch(
      /rider/,
    );
    expect(document.body.textContent).not.toMatch(/committed to the rider/);
  });

  // Break caught: the requests sent in the pool's order or the table's, and not in the order the officer chose them.
  it('sends many in the order they were chosen, and says how many were added', async () => {
    const { user } = open({
      handlers: {
        [ADD]: () =>
          answer(
            AFTER(
              { request: FIVE_ID, stop: STOP_FIVE_ID },
              { request: FOUR_ID, stop: STOP_FOUR_ID },
            ),
            'v2',
          ),
      },
    });
    await ready();
    await user.click(await box('ACC-PR-5WB8C6'));
    await user.click(await box('ACC-PR-4VA9B7'));
    const section = await addSection();
    expect(listed(section).map((item) => item.textContent)).toEqual([
      expect.stringContaining('ACC-PR-5WB8C6'),
      expect.stringContaining('ACC-PR-4VA9B7'),
    ]);
    expect(
      within(section).getByText('2 requests chosen. They follow the last stop, in this order.'),
    ).toBeVisible();

    await user.click(addButton());

    await waitFor(() => {
      expect(sent(ADD)).toHaveLength(1);
    });
    expect(await bodyOf(ADD)).toEqual({ pickup_request_ids: [FIVE_ID, FOUR_ID] });
    expect(await screen.findByText('2 requests are added after the last stop.')).toBeVisible();
    // The choice is let go of once it is added.
    expect(within(await addSection()).getByText('No request is chosen yet.')).toBeVisible();
  });

  it('asks for a request before it sends anything', async () => {
    const { user } = open();
    await ready();
    await box('ACC-PR-4VA9B7');

    await user.click(addButton());

    expect(await screen.findByText('Choose at least one request from the pool.')).toBeVisible();
    expect(sent(ADD)).toHaveLength(0);
  });

  // Break caught: a request promised for a later day than the draft's offered as if it could be added, or one for the day told as carried over.
  it('tells the pool by its promised days: carried over for an earlier day, and too late for this run for a later one', async () => {
    open();
    await ready();
    const table = await within(await addSection()).findByRole('table', {
      name: /Confirmed pickups/,
    });

    const row = (code: string) => within(table).getByText(code).closest('tr') as HTMLElement;
    expect(
      within(row('ACC-PR-6XC7D5')).getByText('Carried over: promised for an earlier day'),
    ).toBeVisible();
    expect(within(row('ACC-PR-7YD6E4')).getByText(STOPS_WORDS.add.laterDay)).toBeVisible();
    expect(within(row('ACC-PR-4VA9B7')).queryByText(/Carried over|later day/)).toBeNull();
  });
});

describe('a request promised for an earlier day', () => {
  // Break caught: a carried-over request sent with no reason (the API refuses it), a reason preselected, or the note a reason asks for not asked.
  it('asks for its reason, with nothing chosen, and for the note a reason asks for, before it sends', async () => {
    const { user } = open({
      handlers: { [ADD]: () => answer(AFTER({ request: OVERDUE_ID, stop: STOP_FOUR_ID }), 'v2') },
    });
    await ready();
    await user.click(await box('ACC-PR-6XC7D5'));
    const section = await addSection();
    const entry = await within(section).findByRole('region', {
      name: 'Carried over from an earlier day',
    });
    const reason = within(entry).getByRole('combobox', { name: /Why it is carried over/ });
    expect(reason).toHaveValue('');
    expect(
      within(reason)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Choose a reason', 'Demo: the run was full yesterday', 'Demo: needs a note']);

    await user.click(addButton());
    expect(
      await within(entry).findByText('Choose why this request is carried over.'),
    ).toBeVisible();
    await user.selectOptions(reason, 'DEMO_NOTE_ME');
    await user.click(addButton());
    expect(await within(entry).findByText('This reason needs a note.')).toBeVisible();
    expect(sent(ADD)).toHaveLength(0);

    await user.type(within(entry).getByRole('textbox', { name: /Note/ }), 'Gate was locked');
    await user.click(addButton());

    await waitFor(() => {
      expect(sent(ADD)).toHaveLength(1);
    });
    expect(await bodyOf(ADD)).toEqual({
      pickup_request_ids: [OVERDUE_ID],
      carryover: [
        { pickup_request_id: OVERDUE_ID, reason_code: 'DEMO_NOTE_ME', note: 'Gate was locked' },
      ],
    });
    const asked = api().requests.find(
      (request) => new URL(request.url).pathname === '/api/v1/reason-definitions',
    );
    expect(new URL(asked?.url ?? 'http://x/').searchParams.get('domain')).toBe('PICKUP_CARRYOVER');
  });

  // Break caught: the server's refusal for a missing reason told as a general failure, or at a request that did nothing wrong.
  it('tells a reason the server asks for at its request, when the page did not', async () => {
    const { user } = open({
      handlers: {
        [ADD]: () =>
          refusal(422, 'REASON_REQUIRED', {
            violations: [
              { in: 'body', pointer: '/pickup_request_ids/1', rule: 'carryover_reason_required' },
            ],
          }),
      },
    });
    await ready();
    await user.click(await box('ACC-PR-4VA9B7'));
    await user.click(await box('ACC-PR-5WB8C6'));

    await user.click(addButton());

    expect(
      await screen.findByText(
        /needs a reason, and a note where the reason asks for one, so none was added/,
      ),
    ).toBeVisible();
    const section = await addSection();
    const fine = itemAt(section, 0);
    const marked = itemAt(section, 1);
    expect(
      within(marked).getByText('Promised for an earlier day: it needs a carry-over reason.'),
    ).toBeVisible();
    expect(within(fine).queryByText(/carry-over reason/)).toBeNull();
    expect(screen.queryByText('1 request is added after the last stop.')).toBeNull();
  });

  it('says plainly that no carry-over reason is configured, and who adds one', async () => {
    const { user } = open({ handlers: { 'GET /reason-definitions': () => json(200, []) } });
    await ready();
    await user.click(await box('ACC-PR-6XC7D5'));

    expect(await screen.findByText(STOPS_WORDS.add.noReasons)).toBeVisible();
    expect(document.body.textContent).not.toContain('settings.reason.manage');
  });
});

describe('a list the server refuses', () => {
  // Break caught: only the first refusal told, a partial success drawn, the valid requests dropped from the choice, or a retry of the refused list under the key of the first attempt.
  it('tells every refused request at its place together, keeps the rest for review, shows no success, and sends a changed list under a new key', async () => {
    let calls = 0;
    const { user } = open({
      handlers: {
        [ADD]: () => {
          calls += 1;
          return calls === 1
            ? refusal(400, 'VALIDATION_FAILED', {
                violations: [
                  { in: 'body', pointer: '/pickup_request_ids/1', rule: 'not_confirmed' },
                  { in: 'body', pointer: '/pickup_request_ids/2', rule: 'before_scheduled_day' },
                ],
              })
            : answer(AFTER(...ONE_ADDED), 'v2');
        },
      },
    });
    await ready();
    await user.click(await box('ACC-PR-4VA9B7'));
    await user.click(await box('ACC-PR-5WB8C6'));
    await user.click(await box('ACC-PR-7YD6E4'));

    await user.click(addButton());

    expect(
      await screen.findByText(/Some of what you chose was not accepted, so none was added/),
    ).toBeVisible();
    const section = await addSection();
    const fine = itemAt(section, 0);
    const notConfirmed = itemAt(section, 1);
    const later = itemAt(section, 2);
    expect(within(notConfirmed).getByText('Not confirmed any more.')).toBeVisible();
    expect(within(later).getByText('Promised for a later day than this run’s.')).toBeVisible();
    expect(within(fine).queryByText(/Not confirmed|later day/)).toBeNull();
    // The choice is kept whole, and nothing was added: no success, and the same three stops.
    expect(listed(section)).toHaveLength(3);
    expect(
      screen.queryByText(/are added after the last stop|is added after the last stop/),
    ).toBeNull();
    expect(
      within(await screen.findByRole('table', { name: 'Stops' })).getAllByRole('row'),
    ).toHaveLength(4);
    expect(document.body.textContent).not.toContain(
      'Diagnostic text that must never reach a screen.',
    );

    // The officer takes the two out and adds the one: a different list, so another request under another key.
    await user.click(within(notConfirmed).getByRole('button', { name: /^Remove ACC-PR-5WB8C6/ }));
    await user.click(
      within(itemAt(await addSection(), 1)).getByRole('button', {
        name: /^Remove ACC-PR-7YD6E4/,
      }),
    );
    await user.click(addButton());

    await waitFor(() => {
      expect(sent(ADD)).toHaveLength(2);
    });
    expect(await bodyOf(ADD)).toEqual({ pickup_request_ids: [FOUR_ID] });
    expect(sent(ADD)[0]?.headers.get('Idempotency-Key')).not.toBe(
      sent(ADD)[1]?.headers.get('Idempotency-Key'),
    );
    expect(await screen.findByText('1 request is added after the last stop.')).toBeVisible();
  });

  // Break caught: a rule told as a general failure, or as the rule's own name.
  it.each([
    [400, 'VALIDATION_FAILED', 'duplicate', 'Chosen twice.'],
    [422, 'ALREADY_MANIFESTED', 'already_manifested', 'Already on a pickup run.'],
    [
      400,
      'VALIDATION_FAILED',
      'not_available',
      'Not available for a pickup run: it is not there, or not one your session acts on.',
    ],
    [
      400,
      'VALIDATION_FAILED',
      'hub_mismatch',
      'Belongs to another hub than the first request chosen.',
    ],
    [
      400,
      'VALIDATION_FAILED',
      'awaiting_cutoff_review',
      'Its late booking still waits for an Ops decision.',
    ],
  ])('tells %s %s as %s at the request', async (status, code, rule, words) => {
    const { user } = open({
      handlers: {
        [ADD]: () =>
          refusal(status, code, {
            violations: [{ in: 'body', pointer: '/pickup_request_ids/0', rule }],
          }),
      },
    });
    await ready();
    await user.click(await box('ACC-PR-4VA9B7'));

    await user.click(addButton());

    expect(await within(itemAt(await addSection(), 0)).findByText(words)).toBeVisible();
    expect(document.body.textContent).not.toContain(rule);
  });

  // Break caught: the reason or the note a person typed lost when the server refuses another request of the list.
  it('keeps the reason and the note that were written for a request that was not refused', async () => {
    const { user } = open({
      handlers: {
        [ADD]: () =>
          refusal(400, 'VALIDATION_FAILED', {
            violations: [{ in: 'body', pointer: '/pickup_request_ids/1', rule: 'not_confirmed' }],
          }),
      },
    });
    await ready();
    await user.click(await box('ACC-PR-6XC7D5'));
    await user.click(await box('ACC-PR-4VA9B7'));
    const entry = await screen.findByRole('region', { name: 'Carried over from an earlier day' });
    await user.selectOptions(
      within(entry).getByRole('combobox', { name: /Why it is carried over/ }),
      'DEMO_NOTE_ME',
    );
    await user.type(within(entry).getByRole('textbox', { name: /Note/ }), 'Full yesterday');

    await user.click(addButton());
    await screen.findByText(/so none was added/);

    expect(within(entry).getByRole('combobox', { name: /Why it is carried over/ })).toHaveValue(
      'DEMO_NOTE_ME',
    );
    expect(within(entry).getByRole('textbox', { name: /Note/ })).toHaveValue('Full yesterday');
  });

  // Break caught: a reason or a note the server refused told nowhere, so that "check what is marked" marks nothing.
  it('tells a carry-over reason or note the server refused at its request', async () => {
    const { user } = open({
      handlers: {
        [ADD]: () =>
          refusal(422, 'REASON_NOT_ACTIVE', {
            violations: [{ in: 'body', pointer: '/carryover/0', rule: 'reason' }],
          }),
      },
    });
    await ready();
    await user.click(await box('ACC-PR-6XC7D5'));
    await user.selectOptions(
      await screen.findByRole('combobox', { name: /Why it is carried over/ }),
      'DEMO_RUN_FULL',
    );

    await user.click(addButton());

    expect(await screen.findByText('The carry-over reason was not accepted.')).toBeVisible();
  });
});

describe('the most a pickup run holds', () => {
  const held = (count: number) =>
    Array.from({ length: count }, (_, at) =>
      stopFixture({
        id: `00000000-0000-4000-8000-${String(at + 1).padStart(12, '0')}`,
        pickup_request_id: `11111111-0000-4000-8000-${String(at + 1).padStart(12, '0')}`,
        sequence: at + 1,
        pickup_summary: summaryFixture('ACC-PR-222222'),
      }),
    );

  // Break caught: a draft told it has room for more than the contract's 64 once requests are held, or taken-off stops counted against it.
  it('tells the room from the stops that hold their request, and stops the choice at it', async () => {
    const { user } = open({ read: () => answer(draft({ stops: held(63) })) });
    await ready();
    const section = await addSection();
    expect(
      await within(section).findByText(
        'This pickup run holds 63 of at most 64 requests, so 1 more can be added.',
      ),
    ).toBeVisible();

    await user.click(await box('ACC-PR-4VA9B7'));

    expect(await box('ACC-PR-5WB8C6')).toBeDisabled();
    expect(within(section).getByText(STOPS_WORDS.add.choiceFull(1))).toBeVisible();
  });

  it('does not count a stop that was taken off against the 64', async () => {
    const stops = [
      ...held(62),
      stopFixture({
        id: '00000000-0000-4000-8000-000000000099',
        pickup_request_id: '11111111-0000-4000-8000-000000000099',
        sequence: 63,
        state: 'SKIPPED',
        skipped: {
          reason_code: 'STOP_REMOVED',
          note: 'Asked off',
          skipped_at: '2026-11-03T09:00:00Z',
        },
        claim_released: true,
        pickup_summary: summaryFixture('ACC-PR-222222'),
      }),
    ];
    open({ read: () => answer(draft({ stops })) });
    await ready();

    expect(
      await within(await addSection()).findByText(
        'This pickup run holds 62 of at most 64 requests, so 2 more can be added.',
      ),
    ).toBeVisible();
  });

  it('is full at 64: it says so, and asks for no pool', async () => {
    open({ read: () => answer(draft({ stops: held(64) })) });
    await ready();

    expect(within(await addSection()).getByText(STOPS_WORDS.add.full(64))).toBeVisible();
    expect(poolReads()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: ADD_BUTTON })).toBeNull();
  });

  // Break caught: the server's refusal of a list that is over the limit told nowhere (it names no request).
  it('tells a list the server finds over the limit above the list, and keeps the choice', async () => {
    const { user } = open({
      handlers: {
        [ADD]: () =>
          refusal(400, 'VALIDATION_FAILED', {
            violations: [{ in: 'body', pointer: '/pickup_request_ids', rule: 'capacity' }],
          }),
      },
    });
    await ready();
    await user.click(await box('ACC-PR-4VA9B7'));

    await user.click(addButton());

    expect(await screen.findByText(STOPS_WORDS.add.capacity(64))).toBeVisible();
    expect(listed(await addSection())).toHaveLength(1);
  });
});

describe('a draft that changed, and an answer that was lost', () => {
  // Break caught: an addition replayed by the page on the new version (a stale edit applied), or the choice dropped by the reload.
  it('tells a changed run, keeps the choice, reads the run and the pool again, and adds again only when the officer says so, on the version then read', async () => {
    let reads = 0;
    let calls = 0;
    const { user } = open({
      read: () => {
        reads += 1;
        return answer(
          reads === 1 ? draft() : withAdded([], { code: 'ACC-MF-Q92422' }),
          reads === 1 ? 'v1' : 'v2',
        );
      },
      handlers: {
        [ADD]: () => {
          calls += 1;
          return calls === 1 ? refusal(409, 'STATE_CONFLICT') : answer(AFTER(...ONE_ADDED), 'v3');
        },
      },
    });
    await ready();
    await user.click(await box('ACC-PR-4VA9B7'));
    const poolBefore = poolReads().length;
    await user.click(addButton());

    expect(
      await screen.findByText(/Nothing was added: the pickup run changed after you opened it/),
    ).toBeVisible();
    expect(screen.getByText(/Your choice is kept\./)).toBeVisible();
    expect(sent(ADD)).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Reload the pickup run' }));

    await waitFor(() => {
      expect(reads).toBe(2);
    });
    await waitFor(() => {
      expect(poolReads().length).toBeGreaterThan(poolBefore);
    });
    // The choice is as it was, nothing was sent by the page, and the act is the officer's to make again.
    expect(listed(await addSection())).toHaveLength(1);
    expect(sent(ADD)).toHaveLength(1);
    await user.click(await screen.findByRole('button', { name: ADD_BUTTON }));

    await waitFor(() => {
      expect(sent(ADD)).toHaveLength(2);
    });
    expect(sent(ADD)[1]?.headers.get('If-Match')).toBe('"v2"');
    expect(sent(ADD)[0]?.headers.get('Idempotency-Key')).not.toBe(
      sent(ADD)[1]?.headers.get('Idempotency-Key'),
    );
  });

  // Break caught: a lost answer that offers a fresh addition under a new key (the requests could be added twice), or that lets the choice change under a command that may have been done.
  it('keeps one key, one body and one version for a retry, and locks the choice meanwhile', async () => {
    let calls = 0;
    const { user } = open({
      handlers: {
        [ADD]: () => {
          calls += 1;
          return calls === 1
            ? Promise.reject(new TypeError('Failed to fetch'))
            : answer(AFTER(...ONE_ADDED), 'v2');
        },
      },
    });
    await ready();
    await user.click(await box('ACC-PR-4VA9B7'));
    await user.click(addButton());

    expect(
      await screen.findByText(/could not confirm whether the requests were added/),
    ).toBeVisible();
    expect(await box('ACC-PR-5WB8C6')).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Remove ACC-PR-4VA9B7/ })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => {
      expect(sent(ADD)).toHaveLength(2);
    });
    const [first, second] = sent(ADD);
    expect(first?.headers.get('Idempotency-Key')).toBe(second?.headers.get('Idempotency-Key'));
    expect(first?.headers.get('If-Match')).toBe(second?.headers.get('If-Match'));
    expect(await bodyOf(ADD, 0)).toEqual(await bodyOf(ADD, 1));
    expect(await screen.findByText('1 request is added after the last stop.')).toBeVisible();
  });

  // Break caught: a changed choice sent under the key of an attempt nobody knows the outcome of (the server would refuse the key, or add twice).
  it('sends a changed list under a new key once the officer has looked at the run', async () => {
    let calls = 0;
    const { user } = open({
      handlers: {
        [ADD]: () => {
          calls += 1;
          return calls === 1
            ? Promise.reject(new TypeError('Failed to fetch'))
            : answer(AFTER({ request: FIVE_ID, stop: STOP_FIVE_ID }), 'v2');
        },
      },
    });
    await ready();
    await user.click(await box('ACC-PR-4VA9B7'));
    await user.click(addButton());
    await user.click(await screen.findByRole('button', { name: 'Check the pickup run' }));
    await waitFor(() => {
      expect(sent(READ)).toHaveLength(2);
    });

    await user.click(
      within(itemAt(await addSection(), 0)).getByRole('button', {
        name: /^Remove ACC-PR-4VA9B7/,
      }),
    );
    await user.click(await box('ACC-PR-5WB8C6'));
    await user.click(await screen.findByRole('button', { name: ADD_BUTTON }));

    await waitFor(() => {
      expect(sent(ADD)).toHaveLength(2);
    });
    expect(await bodyOf(ADD)).toEqual({ pickup_request_ids: [FIVE_ID] });
    expect(sent(ADD)[0]?.headers.get('Idempotency-Key')).not.toBe(
      sent(ADD)[1]?.headers.get('Idempotency-Key'),
    );
  });

  // Break caught: a request that is on the draft now (the answer was lost, and the run read again) sent again, for the server to refuse.
  it('flags a request chosen that the draft holds, keeps it, and sends nothing while it stands', async () => {
    const { user } = open({
      read: () => answer(AFTER(...ONE_ADDED)),
    });
    await ready();
    await user.click(await box('ACC-PR-4VA9B7'));
    const row = itemAt(await addSection(), 0);
    expect(within(row).getByText(STOPS_WORDS.add.onTheRun)).toBeVisible();

    await user.click(addButton());

    expect(await screen.findByText(STOPS_WORDS.add.removeOnTheRun)).toBeVisible();
    expect(sent(ADD)).toHaveLength(0);
    expect(listed(await addSection())).toHaveLength(1);
  });
});

describe('what the answer shows of a rider', () => {
  // Break caught: a commitment said of a draft that has no rider, or not said of one that has (the vendor's own cancellation closes with it).
  it('says before the act, and after it, that what is added to a draft with a rider is committed to it', async () => {
    const { user } = open({
      read: () => answer(draft(RIDER_DRAFT)),
      handlers: { [ADD]: () => answer(withAdded([...ONE_ADDED], RIDER_DRAFT), 'v2') },
    });
    await ready();
    expect(within(await addSection()).getByText(STOPS_WORDS.add.withRider)).toBeVisible();
    await user.click(await box('ACC-PR-4VA9B7'));

    await user.click(addButton());

    expect(
      await screen.findByText(
        '1 request is added after the last stop. It is committed to the rider of this pickup run.',
      ),
    ).toBeVisible();
  });

  it('says nothing of a rider for a draft that has none: no rule, no commitment, no assignment', async () => {
    const { user } = open({ handlers: { [ADD]: () => answer(AFTER(...ONE_ADDED), 'v2') } });
    await ready();
    const section = await addSection();
    expect(within(section).queryByText(/rider/)).toBeNull();
    await user.click(await box('ACC-PR-4VA9B7'));
    await user.click(addButton());

    await screen.findByText('1 request is added after the last stop.');
    expect(within(section).queryByText(/rider/)).toBeNull();
    expect(sent(`POST /pickup-manifests/${MANIFEST_ID}/assign-rider`)).toHaveLength(0);
  });
});

describe('while the order of the stops is being changed', () => {
  // Break caught: a request added under an order that is not saved (the order, made for the stops there were, would no longer name them all).
  it('adds nothing until the order is saved or put aside', async () => {
    const { user } = open();
    await ready();
    await user.click(await box('ACC-PR-4VA9B7'));
    await user.click(await screen.findByRole('button', { name: 'Change the order' }));

    expect(addButton()).toBeDisabled();
    expect(within(await addSection()).getByText(STOPS_WORDS.add.ordering)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Discard the changes' }));

    await waitFor(() => {
      expect(addButton()).toBeEnabled();
    });
    expect(within(await addSection()).queryByText(STOPS_WORDS.add.ordering)).toBeNull();
    expect(sent(ADD)).toHaveLength(0);
  });
});

describe('a narrow screen', () => {
  // Break caught: the pool unusable on a phone: no way to choose a request from the cards, or the choice and its act out of reach.
  it('draws the pool as cards, each with its box, and adds from them', async () => {
    narrowRoom();
    const { user } = open({ handlers: { [ADD]: () => answer(AFTER(...ONE_ADDED), 'v2') } });
    await screen.findByRole('heading', { level: 1, name: 'ACC-MF-Q92422' });
    const section = await addSection();
    const cards = await within(section).findByRole('list', { name: /Confirmed pickups waiting/ });
    expect(within(cards).getAllByRole('listitem')).toHaveLength(4);
    expect(within(cards).getByRole('heading', { level: 3, name: 'ACC-PR-4VA9B7' })).toBeVisible();
    expect(within(cards).queryByRole('table')).toBeNull();

    await user.click(within(cards).getByRole('checkbox', { name: 'Choose ACC-PR-4VA9B7' }));
    await user.click(addButton());

    expect(await screen.findByText('1 request is added after the last stop.')).toBeVisible();
    expect(sent(ADD)).toHaveLength(1);
  });
});

describeInterfaceStates('adding requests to a draft', {
  loading: {
    test: async () => {
      const held = byHand();
      open({ handlers: { [POOL]: held.handler } });
      await ready();
      expect(await within(await addSection()).findByText('Loading the pool')).toBeVisible();
      await act(async () => {
        await held.answer(page([FOUR, FIVE, OVERDUE]));
      });
    },
  },
  empty: {
    test: async () => {
      open({ handlers: { [POOL]: () => page([]) } });
      await ready();
      expect(await screen.findByRole('heading', { name: 'The pool is empty' })).toBeVisible();
    },
  },
  'validation error': {
    test: async () => {
      const { user } = open();
      await ready();
      await user.click(await box('ACC-PR-4VA9B7'));
      await user.click(await box('ACC-PR-6XC7D5'));
      await user.click(addButton());
      expect(await screen.findByText('Choose why this request is carried over.')).toBeVisible();
    },
  },
  error: {
    test: async () => {
      open({ handlers: { [POOL]: () => errorResponse(500, 'INTERNAL_ERROR') } });
      await ready();
      expect(
        (
          await within(await addSection()).findAllByText(
            /pool of confirmed pickups could not be loaded/,
          )
        ).length,
      ).toBeGreaterThan(0);
      expect(document.body.textContent).not.toContain(
        'Diagnostic text that must never reach a screen.',
      );
    },
  },
  retry: {
    test: async () => {
      let calls = 0;
      const { user } = open({
        handlers: {
          [POOL]: () => (calls++ === 0 ? errorResponse(500, 'INTERNAL_ERROR') : page([FOUR])),
        },
      });
      await ready();
      await user.click(
        await within(await addSection()).findByRole('button', { name: /retry|try again/i }),
      );
      expect(await box('ACC-PR-4VA9B7')).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      const { user } = open({ handlers: { [ADD]: () => refusal(409, 'STATE_CONFLICT') } });
      await ready();
      await user.click(await box('ACC-PR-4VA9B7'));
      await user.click(addButton());
      expect(await screen.findByText(/the pickup run changed after you opened it/)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Reload the pickup run' })).toBeVisible();
    },
  },
  success: {
    test: async () => {
      const { user } = open({ handlers: { [ADD]: () => answer(AFTER(...ONE_ADDED), 'v2') } });
      await ready();
      await user.click(await box('ACC-PR-4VA9B7'));
      await user.click(addButton());
      expect(await screen.findByText('1 request is added after the last stop.')).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open({ handlers: { [POOL]: () => refusal(403, 'PERMISSION_DENIED') } });
      await ready();
      expect(
        (await within(await addSection()).findAllByText(/Your account can’t see pickup requests/))
          .length,
      ).toBeGreaterThan(0);
      expect(document.body.textContent).not.toMatch(/pickup\.read/);
    },
  },
});
