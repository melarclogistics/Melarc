import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { byHand } from '../../../test-support/by-hand';
import { errorResponse, json } from '../../../test-support/fake-api';
import {
  answer,
  api,
  bodyOf,
  draft,
  EDITOR,
  KEY,
  open,
  poolReads,
  READ,
  ready,
  REMOVE,
  REQUEST_TWO_ID,
  RIDER_ID,
  rowOf,
  sent,
  stopFixture,
  STOP_THREE_ID,
  STOP_TWO_ID,
  THREE,
  TWO,
  withSecondTakenOff,
  YESTERDAY,
} from '../../../test-support/manifest-edit-harness';
import { refusal } from '../../../test-support/staff-api';

/**
 * Taking a stop off a draft pickup run (`removePickupStop`; R14, `AC-SLICE-002-31`): per stop of a draft, for a holder of the key, with a note. The stop stays as history (skipped as taken off, with the
 * note), the request's fate is told **only as a read of the request after the act shows it**, and a stale version re-reads the run and replays nothing.
 */
const NOTE = 'The shop asked for another day';
/** What a read of the request after the act lets the page say: released by the act, and nothing of the pool, which the pool below shows (Batch 13, C1). */
const RELEASED =
  'The request is still confirmed, and taking the stop off released it. The pool below shows whether another run holds it now.';
const RELEASED_NO_RIDER =
  'The request is still confirmed, and taking the stop off released it: no rider is committed to it. The pool below shows whether another run holds it now.';
const RIDER_DRAFT = { assigned_rider_id: RIDER_ID, assigned_at: '2026-11-03T08:00:00Z' } as const;

afterEach(() => {
  expect(api().unhandled).toEqual([]);
  api().restore();
});

const takeOff = (code: string, sequence: number) => `Take off stop ${String(sequence)}, ${code}`;
const dialog = (sequence: number) =>
  screen.getByRole('alertdialog', { name: `Take stop ${String(sequence)} off the pickup run?` });

/** Opens the question of the second stop's removal. */
async function ask(user: ReturnType<typeof open>['user']) {
  await ready();
  const row = await rowOf('ACC-PR-9WXH4T');
  await user.click(within(row).getByRole('button', { name: takeOff('ACC-PR-9WXH4T', 2) }));
  return dialog(2);
}
const confirm = (question: HTMLElement) =>
  within(question).getByRole('button', { name: 'Take the stop off' });
const writeNote = async (
  user: ReturnType<typeof open>['user'],
  question: HTMLElement,
  note = NOTE,
) => {
  await user.type(within(question).getByRole('textbox', { name: /Why it is taken off/ }), note);
};

describe('who is offered it, and for which stops', () => {
  // Break caught: the act drawn for a session that cannot do it, or for a stop that is not to be worked, or for a run that has gone out.
  it('is offered for each stop still to be worked of a draft, to a holder of the key', async () => {
    open({
      read: () =>
        answer(
          draft({
            stops: [
              stopFixture(),
              stopFixture({
                id: STOP_TWO_ID,
                pickup_request_id: REQUEST_TWO_ID,
                sequence: 2,
                state: 'SKIPPED',
                skipped: { reason_code: 'REQUEST_CANCELLED', skipped_at: '2026-11-03T10:00:00Z' },
              }),
              stopFixture({ id: STOP_THREE_ID, pickup_request_id: THREE.id, sequence: 3 }),
            ],
          }),
        ),
    });
    await ready();

    expect(await screen.findAllByRole('button', { name: /^Take off stop / })).toHaveLength(2);
    expect(
      within(await rowOf('ACC-PR-7KQ2MZ')).getByRole('button', {
        name: takeOff('ACC-PR-7KQ2MZ', 1),
      }),
    ).toBeVisible();
    // A stop that was resolved already (its request was cancelled) has nothing to take off.
    expect(
      within(await rowOf('ACC-PR-9WXH4T')).queryByRole('button', { name: /Take off/ }),
    ).toBeNull();
  });

  it.each([
    ['a session without the key', ['pickup.read'], draft()],
    ['a dispatched run', EDITOR, draft({ state: 'DISPATCHED', assigned_rider_id: RIDER_ID })],
    ['a cancelled run', EDITOR, draft({ state: 'CANCELLED' })],
  ])('is not offered for %s, and no sentence promises it', async (_name, keys, manifest) => {
    open({ keys, read: () => answer(manifest) });
    await ready();

    expect(screen.queryByRole('button', { name: /Take off/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/taken off|take off/i);
  });

  // Break caught (the Product Owner's reading of the draft's day): a ban on taking a stop off a draft whose day has passed, which is how its requests are planned again.
  it('is offered for a draft whose day has passed, which is how its requests are planned again', async () => {
    const { user } = open({
      read: () => answer(draft({ service_date: YESTERDAY })),
      handlers: {
        [REMOVE]: () => answer(withSecondTakenOff(NOTE, { service_date: YESTERDAY }), 'v2'),
      },
    });
    const question = await ask(user);
    await writeNote(user, question);
    await user.click(confirm(question));

    expect(
      await screen.findByText(/Stop 2 \(ACC-PR-9WXH4T\) is taken off the pickup run\./),
    ).toBeVisible();
    expect(sent(REMOVE)).toHaveLength(1);
  });
});

describe('taking a stop off', () => {
  // Break caught: the act sent with no note, with another stop, without the version read or a key, or by a click that was only meant to ask.
  it('asks for a note first, then sends the stop and the note under the version read and a key, and keeps the stop as history', async () => {
    let reads = 0;
    const { user } = open({
      read: () => {
        reads += 1;
        return answer(draft(), reads === 1 ? 'v1' : 'v-again');
      },
      handlers: { [REMOVE]: () => answer(withSecondTakenOff(), 'v2') },
    });
    const question = await ask(user);
    expect(within(question).getByText(/stays in the history of this pickup run/)).toBeVisible();
    expect(sent(REMOVE)).toHaveLength(0);

    await user.click(confirm(question));
    expect(await within(question).findByText('Write a note saying why.')).toBeVisible();
    expect(sent(REMOVE)).toHaveLength(0);

    await writeNote(user, question, `  ${NOTE}  `);
    await user.click(confirm(question));

    await waitFor(() => {
      expect(sent(REMOVE)).toHaveLength(1);
    });
    const post = sent(REMOVE)[0];
    expect(post?.headers.get('If-Match')).toBe('"v1"');
    expect(post?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(await bodyOf(REMOVE)).toEqual({ stop_id: STOP_TWO_ID, note: NOTE });
    // The stop stays, marked, with its note: the history of the run.
    const row = await rowOf('ACC-PR-9WXH4T');
    await waitFor(() => {
      expect(within(row).getByText('Taken off the run')).toBeVisible();
    });
    expect(within(row).getByText(`Note: ${NOTE}`)).toBeVisible();
    expect(within(row).getByText('Ops took it off the run before it went out.')).toBeVisible();
    expect(within(row).queryByRole('button', { name: /Take off/ })).toBeNull();
    // The answer is the page's read: the run is not read again, and it is told as it is.
    expect(reads).toBe(1);
    const facts = within(screen.getByText('Service date').closest('dl') as HTMLElement);
    expect(facts.getByText('3 stops, 1 taken off')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('puts focus on the news of the act, and gives it back to the stop that asked when the question is put away', async () => {
    const { user } = open({ handlers: { [REMOVE]: () => answer(withSecondTakenOff(), 'v2') } });
    const question = await ask(user);
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(sent(REMOVE)).toHaveLength(0);
    await waitFor(() => {
      expect(
        within(screen.getByRole('table', { name: 'Stops' })).getByRole('button', {
          name: takeOff('ACC-PR-9WXH4T', 2),
        }),
      ).toHaveFocus();
    });

    await user.click(
      within(await rowOf('ACC-PR-9WXH4T')).getByRole('button', {
        name: takeOff('ACC-PR-9WXH4T', 2),
      }),
    );
    await writeNote(user, dialog(2));
    await user.click(confirm(dialog(2)));

    const news = await screen.findByText(/is taken off the pickup run\./);
    await waitFor(() => {
      expect(news.closest('.pickup-notice')).toHaveFocus();
    });
  });

  // Break caught: a removal that changes what the pool shows only after the officer reloads the page.
  it('reads the pool again once the stop is off, and not the run', async () => {
    const { user } = open({ handlers: { [REMOVE]: () => answer(withSecondTakenOff(), 'v2') } });
    await ask(user);
    const before = poolReads().length;
    expect(before).toBeGreaterThan(0);
    await writeNote(user, dialog(2));
    await user.click(confirm(dialog(2)));

    await screen.findByText(/is taken off the pickup run\./);
    await waitFor(() => {
      expect(poolReads().length).toBeGreaterThan(before);
    });
    expect(sent(READ)).toHaveLength(1);
  });
});

describe('what is told of the request, and only as it is shown', () => {
  /** Opens, takes the second stop off, and waits for the news. */
  async function takenOff(options: Parameters<typeof open>[0] = {}) {
    const opened = open({
      ...options,
      handlers: { [REMOVE]: () => answer(withSecondTakenOff(), 'v2'), ...options.handlers },
    });
    const question = await ask(opened.user);
    await writeNote(opened.user, question);
    await opened.user.click(confirm(question));
    await screen.findByText(/is taken off the pickup run\./);
    return opened;
  }

  // Break caught: "back in the pool" said at once, from the act alone, for a request nobody has read since.
  it('says only that the stop was taken off, and that it stays, until the request is read', async () => {
    const held = byHand();
    let reads = 0;
    const { user } = open({
      handlers: {
        [REMOVE]: () => answer(withSecondTakenOff(), 'v2'),
        [`GET /pickup-requests/${REQUEST_TWO_ID}`]: (request) => {
          reads += 1;
          return reads === 1 ? answer(TWO, 'r1') : held.handler(request);
        },
      },
    });
    const question = await ask(user);
    await writeNote(user, question);
    await user.click(confirm(question));

    expect(
      await screen.findByText(
        'Stop 2 (ACC-PR-9WXH4T) is taken off the pickup run. It stays in the history of the run, with your note.',
      ),
    ).toBeVisible();
    await waitFor(() => {
      expect(held.waiting()).toBe(1);
    });
    expect(document.body.textContent).not.toMatch(
      /released it|back in the pool|cancelled in the meantime/,
    );
    await held.answer(answer(TWO, 'r1'));
    expect(await screen.findByText(RELEASED)).toBeVisible();
  });

  it('says the request is confirmed and released, and points to the pool, when a read after the act shows it', async () => {
    await takenOff();

    expect(await screen.findByText(RELEASED)).toBeVisible();
  });

  // Break caught (Batch 13, C1): a request another officer's draft took again told as free, because the request carries no flag that says it is on a run and a rider flag that is missing or false proves nothing of the pool.
  it('does not say the request is free: another draft may have taken it, and the pool below is where that shows', async () => {
    await takenOff();
    expect(await screen.findByText(RELEASED)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/back in the pool|is free|is available/);
    // The pool was read again after the act and does not list it: it is another run's now.
    const pool = await screen.findByRole('table', { name: /Confirmed pickups waiting/ });
    await waitFor(() => {
      expect(poolReads().length).toBeGreaterThan(1);
    });
    expect(within(pool).queryByText('ACC-PR-9WXH4T')).toBeNull();
  });

  // Break caught: "no rider is committed" said of a run that has no rider (an assignment invented), or not said where the run has one and the read shows the commitment ended.
  it('says no rider is committed only for a run that has a rider, and only when the read shows it', async () => {
    let reads = 0;
    await takenOff({
      read: () => answer(draft(RIDER_DRAFT)),
      handlers: {
        [REMOVE]: () => answer(withSecondTakenOff(NOTE, RIDER_DRAFT), 'v2'),
        [`GET /pickup-requests/${REQUEST_TWO_ID}`]: () => {
          reads += 1;
          return answer(
            reads === 1 ? { ...TWO, rider_assigned: true } : { ...TWO, rider_assigned: false },
            'r1',
          );
        },
      },
    });

    expect(await screen.findByText(RELEASED_NO_RIDER)).toBeVisible();
  });

  it('says nothing of a rider for a run that has none', async () => {
    await takenOff();

    await screen.findByText(RELEASED);
    expect(document.body.textContent).not.toMatch(/rider is committed|no rider/);
  });

  // Break caught: a request cancelled meanwhile told as back in the pool, or as having lost its status or the charge decision made on it.
  it('tells a request cancelled in the meantime as cancelled, keeping its status and its charge decision', async () => {
    let reads = 0;
    await takenOff({
      handlers: {
        [`GET /pickup-requests/${REQUEST_TWO_ID}`]: () => {
          reads += 1;
          return answer(reads === 1 ? TWO : { ...TWO, state: 'CANCELLED' }, 'r1');
        },
      },
    });

    expect(
      await screen.findByText(
        'The request was cancelled in the meantime, so it keeps its status and the charge decision made when it was cancelled, and it does not go back to the pool.',
      ),
    ).toBeVisible();
    expect(document.body.textContent).not.toMatch(/back in the pool/);
  });

  // Break caught: a request still committed to a rider (it is on another run) told as back in the pool.
  it('promises no return to the pool for a request the read shows is committed to a rider', async () => {
    let reads = 0;
    await takenOff({
      handlers: {
        [`GET /pickup-requests/${REQUEST_TWO_ID}`]: () => {
          reads += 1;
          return answer(reads === 1 ? TWO : { ...TWO, rider_assigned: true }, 'r1');
        },
      },
    });

    await waitFor(() => {
      expect(sent(`GET /pickup-requests/${REQUEST_TWO_ID}`)).toHaveLength(2);
    });
    expect(document.body.textContent).not.toMatch(/back in the pool/);
  });

  // Break caught: a read that cannot say what became of the request told as if it had.
  it('says only that the stop was taken off when the read of the request fails', async () => {
    let reads = 0;
    await takenOff({
      handlers: {
        [`GET /pickup-requests/${REQUEST_TWO_ID}`]: () => {
          reads += 1;
          return reads === 1 ? answer(TWO, 'r1') : errorResponse(500, 'INTERNAL_ERROR');
        },
      },
    });

    await waitFor(() => {
      expect(sent(`GET /pickup-requests/${REQUEST_TWO_ID}`)).toHaveLength(2);
    });
    expect(
      screen.getByText(
        'Stop 2 (ACC-PR-9WXH4T) is taken off the pickup run. It stays in the history of the run, with your note.',
      ),
    ).toBeVisible();
    expect(document.body.textContent).not.toMatch(/back in the pool|cancelled in the meantime/);
  });

  it('reads the request after the act and not before: what the page read when it opened is not the fate', async () => {
    let reads = 0;
    await takenOff({
      handlers: {
        [`GET /pickup-requests/${REQUEST_TWO_ID}`]: () => {
          reads += 1;
          return answer(TWO, 'r1');
        },
      },
    });

    await screen.findByText(RELEASED);
    // One read to name the stop when the page opened, and one after the act.
    expect(reads).toBe(2);
  });
});

describe('a refusal, a stale version and a lost answer', () => {
  // Break caught: a stale version overwritten, or the removal replayed by itself after the run was read again.
  it('tells a changed run as that, keeps the note, reads the run again from the reload and replays nothing', async () => {
    let reads = 0;
    const { user } = open({
      read: () => {
        reads += 1;
        return answer(
          reads === 1 ? draft() : withSecondTakenOff('Taken off by a colleague', {}),
          `v${String(reads)}`,
        );
      },
      handlers: { [REMOVE]: () => refusal(409, 'STATE_CONFLICT') },
    });
    const question = await ask(user);
    await writeNote(user, question);
    await user.click(confirm(question));

    expect(await within(question).findByText(/changed after you opened it/)).toBeVisible();
    expect(within(question).getByRole('textbox', { name: /Why it is taken off/ })).toHaveValue(
      NOTE,
    );
    expect(sent(REMOVE)).toHaveLength(1);
    await user.click(within(question).getByRole('button', { name: 'Reload the record' }));

    await waitFor(() => {
      expect(reads).toBe(2);
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(
      within(await rowOf('ACC-PR-9WXH4T')).getByText('Note: Taken off by a colleague'),
    ).toBeVisible();
    // Nothing was sent again by itself, and the pool was read again with the run.
    expect(sent(REMOVE)).toHaveLength(1);
    expect(poolReads().length).toBeGreaterThan(1);
  });

  it('tells a note the ledger would not keep at the note, and keeps what was written', async () => {
    const { user } = open({
      handlers: {
        [REMOVE]: () =>
          refusal(400, 'VALIDATION_FAILED', {
            violations: [{ in: 'body', pointer: '/note', rule: 'address' }],
          }),
      },
    });
    const question = await ask(user);
    await writeNote(user, question);
    await user.click(confirm(question));

    expect(await within(question).findAllByText(/note was not accepted/i)).not.toHaveLength(0);
    expect(within(question).getByRole('textbox', { name: /Why it is taken off/ })).toHaveValue(
      NOTE,
    );
    expect(document.body.textContent).not.toContain(
      'Diagnostic text that must never reach a screen.',
    );
  });

  // Break caught: a lost answer that offers a fresh removal under a new key, so that the stop could be taken off twice.
  it('keeps one key and one body for a retry after a lost answer', async () => {
    let calls = 0;
    const { user } = open({
      handlers: {
        [REMOVE]: () => {
          calls += 1;
          return calls === 1
            ? Promise.reject(new TypeError('Failed to fetch'))
            : answer(withSecondTakenOff(), 'v2');
        },
      },
    });
    const question = await ask(user);
    await writeNote(user, question);
    await user.click(confirm(question));
    expect(
      await within(question).findByText(/could not confirm whether this was done/),
    ).toBeVisible();
    // The note cannot be changed while the outcome is not known: a changed act would be another act.
    expect(within(question).getByRole('textbox', { name: /Why it is taken off/ })).toHaveAttribute(
      'readonly',
    );

    await user.click(within(question).getByRole('button', { name: 'Try again' }));

    await waitFor(() => {
      expect(sent(REMOVE)).toHaveLength(2);
    });
    const [first, second] = sent(REMOVE);
    expect(first?.headers.get('Idempotency-Key')).toBe(second?.headers.get('Idempotency-Key'));
    expect(await bodyOf(REMOVE, 0)).toEqual(await bodyOf(REMOVE, 1));
    expect(first?.headers.get('If-Match')).toBe(second?.headers.get('If-Match'));
    expect(await screen.findByText(/is taken off the pickup run\./)).toBeVisible();
  });

  // Break caught: a stop taken off twice by a double press while the first is on its way.
  it('sends nothing twice while the act is on its way', async () => {
    const held = byHand();
    const { user } = open({ handlers: { [REMOVE]: held.handler } });
    const question = await ask(user);
    await writeNote(user, question);

    await user.click(confirm(question));
    await user.click(confirm(question));

    expect(held.waiting()).toBe(1);
    expect(sent(REMOVE)).toHaveLength(1);
    await held.answer(json(200, withSecondTakenOff(), { ETag: '"v2"' }));
  });
});

describe('what the run keeps in its facts', () => {
  it('tells the stops that were taken off beside the stops it lists', async () => {
    open({ read: () => answer(withSecondTakenOff()) });
    await ready();

    const facts = within(screen.getByText('Service date').closest('dl') as HTMLElement);
    expect(facts.getByText('3 stops, 1 taken off')).toBeVisible();
  });
});
