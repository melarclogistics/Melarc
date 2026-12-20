import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  installFakeApi,
  json,
  type FakeApi,
  type Handler,
} from '../../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../../test-support/interface-states';
import { narrowRoom, restoreRoom } from '../../../../test-support/narrow-room';
import { renderApp } from '../../../../test-support/render-app';
import { poolItem, poolPage } from '../../../../test-support/planning-fixture';
import { riderDetailFixture, riderFixture } from '../../../../test-support/rider-fixture';
import {
  blockerFixture,
  cardFixture,
  CODE,
  DAY,
  editAnswerOf,
  maskedOriginalFixture,
  maskedStopFixture,
  OTHER_RUN_ID,
  ORDER,
  nth,
  openReportFixture,
  originalFixture,
  readinessFixture,
  readinessPage,
  reasonsAnswer,
  RELEASED,
  RIDER_ID,
  RUN_HUB_ID,
  RUN_ID,
  runFixture,
  SOME_HINT,
  SOME_NUMBER,
  STOP,
  stopFixture,
} from '../../../../test-support/run-fixture';
import { etag, refusal, sessionWith, staffApi } from '../../../../test-support/staff-api';

/**
 * `/delivery-runs/{id}` as the planning of a draft (SLICE-002, E3 R12; X83 to X88): where the run stands, each parcel's call in effect, the server's counts and collection, the rider's readiness and each
 * act of planning on its own control, with the headers its operation declares. **The server decides**: the page shows what it read and what an act answered, and never a number of a recipient.
 */
const PATH = `/delivery-runs/${RUN_ID}`;
const READ = `GET /delivery-runs/${RUN_ID}`;
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLANNER = [
  'dispatch.read',
  'dispatch.run.create',
  'dispatch.run.sequence',
  'dispatch.run.assign',
  'dispatch.readiness.record',
  'settings.reason.read',
];

let api: FakeApi;
// **The run's day is today** (Batch 12, finding F): the page judges the day of a draft against the day it is in Accra before it offers the release, so these tests are held at a morning of the day the sample
// runs are for, and a test of another day says so. Only the date is the test's: the timers stay real, so that the screen's own waits (and the user's keystrokes) run as they do.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${DAY}T10:00:00.000Z`));
});
afterEach(() => {
  vi.useRealTimers();
  expect(api.unhandled).toEqual([]);
  api.restore();
  restoreRoom();
});

const answer = (body: unknown, version = 'v1'): Response => json(200, body, etag(version));

function open(
  read: Handler = () => answer(runFixture()),
  keys: readonly string[] = PLANNER,
  handlers: Record<string, Handler> = {},
) {
  api = installFakeApi(
    staffApi(
      sessionWith(keys, { authorized_hubs: [{ id: RUN_HUB_ID, display_name: 'Accra Central' }] }),
      {
        [READ]: read,
        [`GET /ops/riders/${RIDER_ID}`]: () =>
          json(
            200,
            riderDetailFixture(riderFixture({ id: RIDER_ID, full_name: 'Kofi Rider' }), []),
            etag('rd1'),
          ),
        'GET /rider-readiness': () => json(200, readinessPage()),
        ...handlers,
      },
    ),
  );
  return renderApp(PATH);
}

const table = async (): Promise<HTMLElement> => {
  const found = await screen.findByRole('table', { name: 'Parcels of the run' });
  await waitFor(() => {
    expect(found).not.toHaveAttribute('aria-busy', 'true');
  });
  return found;
};
const sent = (route: string) =>
  api.requests.filter(
    (request) =>
      `${request.method} ${new URL(request.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );
const ready = readinessFixture({
  ready: false,
  failures: ['not_checked_in'],
  status: null,
  motorcycle: null,
});

describe('the run as it stands', () => {
  it('tells the parcels, the calls in effect, the server’s counts and the collection, and no number of a recipient', async () => {
    open(() =>
      answer(
        runFixture({
          stops: [stopFixture('a'), stopFixture('b', { confirmation_state: 'AWAITING_ATTEMPT' })],
        }),
      ),
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'ACC-DR-7KQ2MZ' })).toBeVisible();
    const rows = within(await table()).getAllByRole('rowheader');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining(CODE.a),
      expect.stringContaining(CODE.b),
    ]);
    expect(within(rows[0]?.closest('tr') as HTMLElement).getByText('Confirmed')).toBeVisible();
    expect(
      within(rows[1]?.closest('tr') as HTMLElement).getByText('Waiting for the call'),
    ).toBeVisible();
    expect((await screen.findAllByText('Kofi Rider')).length).toBeGreaterThan(0);
    // The server's own counts and collection: never worked out from the list.
    expect(screen.getAllByText('GH₵70.00').length).toBeGreaterThan(0);
    expect(screen.getByText('1 pickup, 3 packages declared')).toBeVisible();
    // A staff read carries the number of each recipient; the run's page is not the authorised record of a call, and draws none.
    expect(document.body.textContent).not.toContain(SOME_NUMBER);
    // The parcel opens its call on the page of the call.
    expect(within(nth(rows, 0)).getByRole('link', { name: CODE.a })).toHaveAttribute(
      'href',
      `/pre-dispatch-confirmation/${ORDER.a}?run=${RUN_ID}`,
    );
    // Nothing starts a run from this page.
    expect(screen.queryByRole('button', { name: /start|dispatch/i })).toBeNull();
  });

  // Break caught: a run whose parcels carry the masked card and the masked original the contract allows (5.193.0: the card's number as a hint, the original with none) refused whole or drawn otherwise, or the hint drawn in place of the number: the page draws what it drew from the full forms, and neither.
  it('draws the same run from the masked card and original as from the full ones, and draws neither the number nor its hint', async () => {
    const LABEL = { recipient_name: 'Kofi Label', destination: { address: 'Old Road, Osu' } };
    const differences = ['RECIPIENT_NAME', 'DESTINATION', 'RECIPIENT_PHONE'];
    const stopsIn = (masked: boolean) => [
      masked
        ? maskedStopFixture('a', { differences, original: maskedOriginalFixture('a', LABEL) })
        : stopFixture('a', { differences, original: originalFixture('a', LABEL) }),
      masked
        ? maskedStopFixture('b', { confirmation_state: 'AWAITING_ATTEMPT' })
        : stopFixture('b', { confirmation_state: 'AWAITING_ATTEMPT' }),
    ];
    let served = false;
    const first = open(() => answer(runFixture({ stops: stopsIn(served) })));
    const full = await table();
    expect(within(full).getAllByRole('rowheader')).toHaveLength(2);
    // The label's words and the difference of the number, which the server says and the page does not draw a number for.
    expect(screen.getByText('The label said Kofi Label.')).toBeVisible();
    expect(screen.getByText('The label said Old Road, Osu.')).toBeVisible();
    expect(screen.getByText('The recipient’s number differs from the label’s.')).toBeVisible();
    const drawnFromFull = full.textContent;
    first.unmount();

    // The same run again, as a staff read may carry it from contract 5.193.0: every card and original masked.
    served = true;
    renderApp(PATH);
    const drawn = await table();
    expect(within(drawn).getAllByRole('rowheader')).toHaveLength(2);
    expect(drawn.textContent).toBe(drawnFromFull);
    expect(await screen.findByText('The label said Kofi Label.')).toBeVisible();
    expect(screen.getByText('The label said Old Road, Osu.')).toBeVisible();
    expect(screen.getByText('The recipient’s number differs from the label’s.')).toBeVisible();
    for (const text of [document.body.textContent, document.body.innerHTML]) {
      expect(text).not.toContain(SOME_NUMBER);
      expect(text).not.toContain(SOME_NUMBER.slice(-7));
      expect(text).not.toContain(SOME_HINT);
      expect(text).not.toContain('******123');
    }
  });

  // Break caught: a parcel added after the release drawn like the others, so that the rider's calls already made and the new ones are told apart by nobody.
  it('marks a parcel added after the release and says nothing of restarting the calls already made', async () => {
    open(() =>
      answer(
        runFixture({
          released_for_confirmation_at: '2026-12-19T07:00:00.000Z',
          stops: [
            stopFixture('a'),
            stopFixture('b', { new_since_release: true, confirmation_state: 'AWAITING_ATTEMPT' }),
          ],
        }),
      ),
    );
    const rows = within(await table()).getAllByRole('rowheader');
    expect(
      within(rows[1]?.closest('tr') as HTMLElement).getByText('Added after the release'),
    ).toBeVisible();
    expect(
      within(rows[0]?.closest('tr') as HTMLElement).queryByText('Added after the release'),
    ).toBeNull();
  });
});

describe('the release of a run for calls', () => {
  // Break caught: a release offered to a rider the readiness says is not ready, and its failures told in a toast; then the release, once the rider is, under both headers and sending nothing to a customer.
  it('is not offered while the rider is not ready, and is done once the check-in is recorded', async () => {
    let verdict = ready;
    let released = false;
    const { user } = open(
      () =>
        released
          ? answer(runFixture({ released_for_confirmation_at: RELEASED }), 'v2')
          : answer(runFixture()),
      PLANNER,
      {
        'GET /rider-readiness': () => json(200, readinessPage([verdict])),
        [`PUT /riders/${RIDER_ID}/readiness`]: () => {
          verdict = readinessFixture();
          return json(200, verdict);
        },
        // What the API answers: the run, and not what blocks its approval.
        [`POST /delivery-runs/${RUN_ID}/release`]: () => {
          released = true;
          return answer(editAnswerOf(runFixture({ released_for_confirmation_at: RELEASED })), 'v2');
        },
      },
    );

    expect(await screen.findByText('The rider has not checked in today.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Release for calls' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Record the check-in' }));
    const checkIn = await screen.findByRole('alertdialog', {
      name: 'Record the rider’s check-in?',
    });
    await user.click(within(checkIn).getByRole('radio', { name: 'Checked in' }));
    await user.click(within(checkIn).getByRole('button', { name: 'Record the check-in' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    const put = sent(`PUT /riders/${RIDER_ID}/readiness`)[0];
    expect(put?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(await put?.clone().json()).toEqual({ service_date: DAY, status: 'CHECKED_IN' });

    const release = await screen.findByRole('button', { name: 'Release for calls' });
    await waitFor(() => {
      expect(release).toBeEnabled();
    });
    await user.click(release);
    const question = await screen.findByRole('alertdialog', {
      name: 'Release this run for calls?',
    });
    expect(within(question).getByText(/No message goes to any customer/)).toBeVisible();
    await user.click(within(question).getByRole('button', { name: 'Release for calls' }));

    expect(
      await screen.findByText(
        /The run is released: the rider can now call these recipients\. No customer was messaged\./,
      ),
    ).toBeVisible();
    const post = sent(`POST /delivery-runs/${RUN_ID}/release`)[0];
    expect(post?.headers.get('If-Match')).toBe('"v1"');
    expect(post?.headers.get('Idempotency-Key')).toMatch(KEY);
    // The run was read at first, again after the check-in (a release may then be possible), and once more after the release: the release's answer does not say what blocks an approval.
    await waitFor(() => {
      expect(sent(READ)).toHaveLength(3);
    });
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
  });

  // Break caught: the open report of a motorcycle left to anyone to clear, or cleared on the run's version and not the report's.
  it('names a report that blocks the motorcycle and clears it only on the report’s own version, for a session that may', async () => {
    const { user } = open(() => answer(runFixture()), [...PLANNER, 'dispatch.motorcycle.clear'], {
      'GET /rider-readiness': () =>
        json(
          200,
          readinessPage(
            [
              readinessFixture({
                ready: false,
                failures: ['motorcycle_reported'],
                motorcycle: { registration: 'GR-1234-20', serviceable: null, blocked: true },
              }),
            ],
            [openReportFixture()],
          ),
        ),
      [`POST /motorcycle-reports/${String(openReportFixture().id)}/clear`]: () =>
        json(200, {
          ...openReportFixture(),
          etag: undefined,
          cleared_at: '2026-12-19T09:00:00.000Z',
          clear_reason: 'Checked',
        }),
    });
    expect(
      await screen.findByText('The motorcycle has a report open and cannot be used.'),
    ).toBeVisible();
    expect(screen.getByText(/A report is open on GR-1234-20 \(WO-77\)/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Clear the motorcycle for service' }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Clear GR-1234-20 for service?',
    });
    await user.type(within(question).getByRole('textbox', { name: /What was checked/ }), 'Checked');
    await user.click(within(question).getByRole('button', { name: 'Clear for service' }));
    await waitFor(() => {
      expect(sent(`POST /motorcycle-reports/${String(openReportFixture().id)}/clear`)).toHaveLength(
        1,
      );
    });
    const clear = sent(`POST /motorcycle-reports/${String(openReportFixture().id)}/clear`)[0];
    expect(clear?.headers.get('If-Match')).toBe('"report-1"');
    expect(clear?.headers.get('Idempotency-Key')).toBeNull();
  });
});

/**
 * **One rule for the two controls that release a run for calls** (SLICE-002, Batch 12, finding F). A draft whose rider has been given has *Release for calls* at the head of the page and, while the run has not
 * been released, again beside the blocker that says so. At the first contact with the real API (20 December 2026) the rider was not ready: the one at the head was disabled and the one beside the blocker was
 * enabled, and the API refused it (`not_service_day`). Both are now drawn from one answer to *may this run be released now, and is a release on its way* (`run-release.ts`), by one component, with the same
 * words when it cannot be pressed. **The server still decides**: a release that is offered and refused is told as it always was.
 */
describe('the two controls that release a run for calls follow one rule', () => {
  const BLOCKS = 'What keeps the load from being approved';
  const RELEASE = `POST /delivery-runs/${RUN_ID}/release`;
  /** What the API gives a draft that has not been released: the run is not released, and the next act is the release. */
  const NOT_RELEASED = blockerFixture({
    code: 'STATE_CONFLICT',
    rule: 'not_released',
    stop_id: null,
    order_id: null,
    carry_paths: [],
    next_action: 'RELEASE_FOR_CALLS',
  });
  const draft = (overrides: Record<string, unknown> = {}) =>
    runFixture({ blockers: [NOT_RELEASED], ...overrides });
  const NOT_READY = readinessFixture({
    ready: false,
    failures: ['not_checked_in'],
    status: null,
    motorcycle: null,
  });
  const DAY_TEXT = 'Sat 19 Dec 2026';
  const NOT_READY_WORDS = 'The rider is not ready yet: what is missing is listed under the rider.';
  const DAY_TO_COME = `This run is for ${DAY_TEXT}. A run is released for calls on its own day.`;
  const DAY_PASSED = `This run was for ${DAY_TEXT}. A run is released for calls on its own day only, and that day has passed.`;

  /**
   * The two controls the page draws for the release: the one at the head of the page and the one beside the blocker. The question that a press opens has a button of the same name, which is neither.
   */
  const controls = () => {
    const list = screen.queryByRole('list', { name: BLOCKS });
    const found = screen
      .queryAllByRole('button', { name: 'Release for calls' })
      .filter((button) => button.closest('dialog') === null);
    return {
      row: found.find((button) => list?.contains(button) === true),
      head: found.find((button) => list?.contains(button) !== true),
    };
  };
  /** A control the test presses: it fails by name when the page did not draw it. */
  const drawn = (button: HTMLElement | undefined): HTMLElement => {
    if (button === undefined) throw new Error('The page did not draw this control.');
    return button;
  };
  const waitForTheBlocker = () => screen.findByRole('list', { name: BLOCKS });

  // Break caught: a control that is open at the head and shut beside the blocker (or the other way about) for a run that can be released.
  it('are both open for a run of today whose rider is ready, and either opens the one question', async () => {
    const { user } = open(() => answer(draft()), PLANNER, {
      'GET /rider-readiness': () => json(200, readinessPage()),
    });
    await waitForTheBlocker();
    const { head, row } = controls();
    expect(head).toBeEnabled();
    expect(row).toBeEnabled();
    expect(row).not.toHaveAttribute('aria-busy');

    await user.click(drawn(row));
    const question = await screen.findByRole('alertdialog', {
      name: 'Release this run for calls?',
    });
    expect(within(question).getByText(/No message goes to any customer/)).toBeVisible();
    // The question is one: the control at the head of the page opens the same one, and no second is drawn.
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    await user.click(drawn(head));
    expect(await screen.findAllByRole('alertdialog')).toHaveLength(1);
  });

  // Break caught (the first contact with the real API, 20 December 2026): the control beside the blocker open for a rider who is not ready, which the API then refused.
  it('are both shut, with the same words, while the rider is not ready', async () => {
    open(() => answer(draft()), PLANNER, {
      'GET /rider-readiness': () => json(200, readinessPage([NOT_READY])),
    });
    await waitForTheBlocker();
    await screen.findAllByText(NOT_READY_WORDS);

    const { head, row } = controls();
    expect(head).toBeDisabled();
    expect(row).toBeDisabled();
    // The same sentence at the head of the page and beside the blocker, and no other reason.
    expect(screen.getAllByText(NOT_READY_WORDS)).toHaveLength(2);
    expect(screen.queryByText(DAY_TO_COME)).toBeNull();
    expect(screen.queryByText(DAY_PASSED)).toBeNull();
  });

  // Break caught: a run of another day released from the control that does not look at the day, which the API refuses (`not_service_day`).
  it.each([
    ['a day to come', '2026-12-18T10:00:00.000Z', DAY_TO_COME],
    ['a day that has passed', '2026-12-20T10:00:00.000Z', DAY_PASSED],
  ])('are both shut, with the same words, for a run of %s', async (_label, now, words) => {
    vi.setSystemTime(new Date(now));
    open(() => answer(draft()), PLANNER, {
      // The rider's readiness for another day says nothing the officer can mend today (a check-in is for today only), so it is not what the page says.
      'GET /rider-readiness': () => json(200, readinessPage([NOT_READY])),
    });
    await waitForTheBlocker();
    await screen.findAllByText(words);

    const { head, row } = controls();
    expect(head).toBeDisabled();
    expect(row).toBeDisabled();
    expect(screen.getAllByText(words)).toHaveLength(2);
    expect(screen.queryByText(NOT_READY_WORDS)).toBeNull();
  });

  // Break caught: a control beside the blocker of a run that has been released already (a read that is a little behind the act), so that a press asks the API to release it again.
  it('are neither drawn for a run that has been released', async () => {
    open(() => answer(draft({ released_for_confirmation_at: RELEASED })), PLANNER);
    await waitForTheBlocker();

    expect(controls()).toEqual({ head: undefined, row: undefined });
  });

  // Break caught: the control beside the blocker open for a run that has no rider, which the API refuses (`no_rider`): the rider comes first, and the page's one act is to assign one.
  it('are neither drawn for a run that has no rider, and the one act is to give it one', async () => {
    open(() => answer(draft({ assigned_rider_id: null })), PLANNER);
    await waitForTheBlocker();

    expect(controls()).toEqual({ head: undefined, row: undefined });
    expect(screen.getByRole('button', { name: 'Assign a rider' })).toBeEnabled();
  });

  // Break caught: a control drawn for a session that may not release a run, because the blocker names the act.
  it('are neither drawn for a session that may not release a run, and the words of the rider’s state stay', async () => {
    open(
      () => answer(draft()),
      PLANNER.filter((key) => key !== 'dispatch.run.assign'),
      { 'GET /rider-readiness': () => json(200, readinessPage([NOT_READY])) },
    );
    await waitForTheBlocker();
    await screen.findByText(NOT_READY_WORDS);

    expect(controls()).toEqual({ head: undefined, row: undefined });
  });

  // Break caught: a release that is on its way drawn as one that can be pressed again at one of the two places, so that a second press is a second question about an act that was already asked.
  it('both say the release is on its way while it is, ignore a press, and are gone once it is done', async () => {
    let released = false;
    let answerRelease: (response: Response) => void = () => undefined;
    const waiting = new Promise<Response>((resolve) => {
      answerRelease = resolve;
    });
    const { user } = open(
      () =>
        released
          ? answer(runFixture({ released_for_confirmation_at: RELEASED }), 'v2')
          : answer(draft()),
      PLANNER,
      {
        'GET /rider-readiness': () => json(200, readinessPage()),
        [RELEASE]: () => waiting,
      },
    );
    await waitForTheBlocker();
    await user.click(drawn(controls().row));
    const question = await screen.findByRole('alertdialog', {
      name: 'Release this run for calls?',
    });
    await user.click(within(question).getByRole('button', { name: 'Release for calls' }));
    await waitFor(() => {
      expect(sent(RELEASE)).toHaveLength(1);
    });

    // On its way: both controls say so, and neither does anything when it is pressed.
    await waitFor(() => {
      expect(controls().head).toHaveAttribute('aria-busy', 'true');
    });
    expect(controls().row).toHaveAttribute('aria-busy', 'true');
    await user.click(drawn(controls().head));
    await user.click(drawn(controls().row));
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    expect(sent(RELEASE)).toHaveLength(1);

    // The answer comes: the run is released, and neither control is drawn.
    released = true;
    answerRelease(
      answer(editAnswerOf(runFixture({ released_for_confirmation_at: RELEASED })), 'v2'),
    );
    expect(
      await screen.findByText(/The run is released: the rider can now call these recipients/),
    ).toBeVisible();
    await waitFor(() => {
      expect(controls()).toEqual({ head: undefined, row: undefined });
    });
  });

  // Break caught: the server's last word taken away from it. The page knows the calendar day and not the hub's own end of it, so it can offer a release that the API refuses (`not_service_day`): that is told in the API's words, as it always was.
  it('still tell a release that the API refuses for the day in its own words', async () => {
    const { user } = open(() => answer(draft()), PLANNER, {
      'GET /rider-readiness': () => json(200, readinessPage()),
      [RELEASE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'not_service_day' }),
    });
    await waitForTheBlocker();
    await user.click(drawn(controls().head));
    const question = await screen.findByRole('alertdialog', {
      name: 'Release this run for calls?',
    });
    await user.click(within(question).getByRole('button', { name: 'Release for calls' }));

    expect(
      await within(question).findByText('A run is released on its own day only.'),
    ).toBeVisible();
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
  });
});

/**
 * **What blocks an approval is read again after an act that edited the run** (B9-03). The answer of a release, an assignment, an addition, a removal, a move, a cancellation, a reopening or an order is the run
 * without `blockers` and `review_token` (`editAnswerOf`), so the page writes it (its stops and its version are the new truth) and reads the run again at once: until the read has told, the checks are
 * **unread**, which is never "nothing is in the way".
 */
describe('the checks after an act that edited the run', () => {
  const OFFICER = [...PLANNER, 'dispatch.run.dispatch'];
  const OWED = blockerFixture({
    rule: 'rider_call_owed',
    stop_id: STOP.b,
    order_id: ORDER.b,
    carry_paths: [],
    next_action: 'CALL_RECIPIENT',
  });
  const RELEASE = `POST /delivery-runs/${RUN_ID}/release`;
  const releasedRun = (overrides: Record<string, unknown> = {}) =>
    runFixture({ released_for_confirmation_at: RELEASED, ...overrides });

  async function release(user: ReturnType<typeof open>['user']) {
    await user.click(await screen.findByRole('button', { name: 'Release for calls' }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Release this run for calls?',
    });
    await user.click(within(question).getByRole('button', { name: 'Release for calls' }));
  }

  // Break caught: the answer of a release drawn as if it had been read whole, so that a run with a call still owed says "approve the load when you are satisfied" and offers the approval until the next reload.
  it('says the checks are unread while the run is read again, offers no approval, and then draws what the read told', async () => {
    let released = false;
    let reading: (response: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => {
      reading = resolve;
    });
    const { user } = open(() => (released ? held : answer(runFixture())), OFFICER, {
      [RELEASE]: () => {
        released = true;
        return answer(editAnswerOf(releasedRun()), 'v2');
      },
    });
    await release(user);

    // The answer is the new truth for the stops and the version; what blocks the approval is not in it, and the page says so and does not say that nothing does.
    expect(
      await screen.findByText('Reading what keeps the load from being approved…'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    expect(screen.queryByText(/Approve the load when you are satisfied/)).toBeNull();
    expect(screen.queryByRole('heading', { name: /Not ready to approve/ })).toBeNull();
    expect(
      screen.getByText(
        'Released for calls. The checks that say whether the load can be approved have not been read since the change.',
      ),
    ).toBeVisible();

    // The read tells what blocks it, on the token it was read with.
    reading(answer(releasedRun({ blockers: [OWED], review_token: 'token-2' }), 'v2'));
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Not ready to approve: 1 thing needs attention',
      }),
    ).toBeVisible();
    expect(screen.queryByText('Reading what keeps the load from being approved…')).toBeNull();
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    expect(sent(READ)).toHaveLength(2);
  });

  // Break caught: a run released and read again, whose second read said nothing blocks it, drawn as one that cannot be told apart from a run nobody has read since the release.
  it('offers the approval once the read says that nothing blocks it, on the token of that read', async () => {
    let released = false;
    const { user } = open(
      () =>
        released
          ? answer(releasedRun({ blockers: [], review_token: 'token-2' }), 'v2')
          : answer(runFixture()),
      OFFICER,
      {
        [RELEASE]: () => {
          released = true;
          return answer(editAnswerOf(releasedRun()), 'v2');
        },
      },
    );
    await release(user);
    expect(
      await screen.findByText(/Released for calls\. Approve the load when you are satisfied/),
    ).toBeVisible();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Approve the load' })).toBeEnabled();
    });
    expect(screen.queryByRole('button', { name: 'Read the checks' })).toBeNull();
  });

  // Break caught: a change that was saved but whose checks could not be read, told as a failure of the change, or as nothing at all: the approval must stay off and the officer must have a way to read them.
  it('says the change was saved when the checks cannot be read, keeps the approval off, and reads them when asked', async () => {
    let released = false;
    let reads = 0;
    const { user } = open(
      () => {
        if (!released) return answer(runFixture());
        reads += 1;
        return reads === 1
          ? refusal(500, 'INTERNAL_ERROR')
          : answer(releasedRun({ blockers: [], review_token: 'token-2' }), 'v2');
      },
      OFFICER,
      {
        [RELEASE]: () => {
          released = true;
          return answer(editAnswerOf(releasedRun()), 'v2');
        },
      },
    );
    await release(user);

    // The change stands; what the page cannot say it does not say, and it says it once: the line that tells any kept page's failed refresh is not drawn beside it.
    expect(await screen.findByText(/Your change was saved\./)).toBeVisible();
    expect(screen.queryByText('This could not be refreshed.')).toBeNull();
    expect(screen.getAllByRole('button', { name: /Try again|Read the checks/ })).toHaveLength(1);
    expect(
      screen.getByText(/The run is released: the rider can now call these recipients/),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    expect(screen.queryByText(/Approve the load when you are satisfied/)).toBeNull();
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();

    // The retry reads the run, and the page is whole again.
    await user.click(screen.getByRole('button', { name: 'Read the checks' }));
    await waitFor(() => {
      expect(screen.queryByText(/Your change was saved\./)).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Approve the load' })).toBeEnabled();
    });
    expect(reads).toBe(2);
  });

  // Break caught: a retry of the read that leaves the checks unread (a button that does nothing), or that reads another run.
  it('keeps the approval off and the retry offered when the read fails again', async () => {
    let released = false;
    const { user } = open(
      () => (released ? refusal(500, 'INTERNAL_ERROR') : answer(runFixture())),
      OFFICER,
      {
        [RELEASE]: () => {
          released = true;
          return answer(editAnswerOf(releasedRun()), 'v2');
        },
      },
    );
    await release(user);
    await user.click(await screen.findByRole('button', { name: 'Read the checks' }));
    await waitFor(() => {
      expect(sent(READ)).toHaveLength(3);
    });
    expect(await screen.findByText(/Your change was saved\./)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Read the checks' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
  });
});

describe('the motorcycle a rider takes with the check-in', () => {
  const PUT = `PUT /riders/${RIDER_ID}/readiness`;
  const SUBSTITUTER = [...PLANNER, 'dispatch.motorcycle.substitute'];

  // Break caught: another motorcycle given to a rider by a session that may not substitute one (the server refuses it after the officer was invited to), or a substitution sent with no registration.
  it('offers another motorcycle only to a session that may substitute one, asks for its registration and sends it under a key', async () => {
    const { user } = open(() => answer(runFixture()), SUBSTITUTER, {
      [PUT]: () =>
        json(
          200,
          readinessFixture({
            motorcycle: { registration: 'GR-9999-21', serviceable: null, blocked: false },
          }),
        ),
    });
    await user.click(await screen.findByRole('button', { name: 'Record the check-in' }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Record the rider’s check-in?',
    });
    await user.click(within(question).getByRole('radio', { name: 'Checked in' }));
    expect(within(question).getByText('The rider holds GR-1234-20.')).toBeVisible();
    const other = within(question).getByRole('checkbox', {
      name: 'Give the rider another motorcycle (a substitution)',
    });
    expect(other).not.toBeChecked();
    expect(
      within(question).queryByRole('textbox', { name: /Registration of the other motorcycle/ }),
    ).toBeNull();

    // The other motorcycle is named before anything is sent.
    await user.click(other);
    await user.click(within(question).getByRole('button', { name: 'Record the check-in' }));
    expect(
      await within(question).findByText('Give the registration of the other motorcycle.'),
    ).toBeVisible();
    expect(sent(PUT)).toHaveLength(0);
    await user.type(
      within(question).getByRole('textbox', { name: /Registration of the other motorcycle/ }),
      'GR-9999-21',
    );
    await user.click(within(question).getByRole('button', { name: 'Record the check-in' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(sent(PUT)[0]?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(await sent(PUT)[0]?.clone().json()).toEqual({
      service_date: DAY,
      status: 'CHECKED_IN',
      motorcycle_registration: 'GR-9999-21',
    });
  });

  // Break caught: a substitution the officer chose, wrote and then took back, sent all the same with the registration still in the field.
  it('sends no other motorcycle when the substitution was chosen and then taken back', async () => {
    const { user } = open(() => answer(runFixture()), SUBSTITUTER, {
      [PUT]: () => json(200, readinessFixture()),
    });
    await user.click(await screen.findByRole('button', { name: 'Record the check-in' }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Record the rider’s check-in?',
    });
    await user.click(within(question).getByRole('radio', { name: 'Checked in' }));
    const other = within(question).getByRole('checkbox', {
      name: 'Give the rider another motorcycle (a substitution)',
    });
    await user.click(other);
    await user.type(
      within(question).getByRole('textbox', { name: /Registration of the other motorcycle/ }),
      'GR-9999-21',
    );
    await user.click(other);
    expect(
      within(question).queryByRole('textbox', { name: /Registration of the other motorcycle/ }),
    ).toBeNull();
    await user.click(within(question).getByRole('button', { name: 'Record the check-in' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(await sent(PUT)[0]?.clone().json()).toEqual({ service_date: DAY, status: 'CHECKED_IN' });
  });

  // Break caught: a way to change the motorcycle held offered to a session whose key does not allow it, or a plain check-in that sends the motorcycle held as if it were a change.
  it('offers a session that may not substitute one no way to change the motorcycle held, says so, and sends a plain check-in', async () => {
    const { user } = open(() => answer(runFixture()), PLANNER, {
      [PUT]: () => json(200, readinessFixture()),
    });
    await user.click(await screen.findByRole('button', { name: 'Record the check-in' }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Record the rider’s check-in?',
    });
    expect(within(question).getByText('The rider holds GR-1234-20.')).toBeVisible();
    expect(
      within(question).getByText(
        'Giving the rider another motorcycle is for an officer who may substitute one.',
      ),
    ).toBeVisible();
    expect(within(question).queryByRole('checkbox', { name: /another motorcycle/ })).toBeNull();
    expect(within(question).queryByRole('textbox', { name: /otorcycle/ })).toBeNull();

    await user.click(within(question).getByRole('radio', { name: 'Checked in' }));
    await user.click(within(question).getByRole('button', { name: 'Record the check-in' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(await sent(PUT)[0]?.clone().json()).toEqual({ service_date: DAY, status: 'CHECKED_IN' });
  });

  // Break caught: a refusal for want of authority (a bike taken after one was given back today is a substitution, which the read does not say) told as a fault to try again.
  it('tells a motorcycle taken after one was given back, refused for want of authority, in words', async () => {
    const { user } = open(() => answer(runFixture()), PLANNER, {
      'GET /rider-readiness': () => json(200, readinessPage([ready])),
      [PUT]: () => refusal(403, 'INSUFFICIENT_AUTHORITY'),
    });
    await user.click(await screen.findByRole('button', { name: 'Record the check-in' }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Record the rider’s check-in?',
    });
    await user.click(within(question).getByRole('radio', { name: 'Checked in' }));
    await user.type(
      within(question).getByRole('textbox', { name: /Motorcycle registration/ }),
      'GR-9999-21',
    );
    await user.click(within(question).getByRole('button', { name: 'Record the check-in' }));
    expect(
      await within(question).findByText(
        'Giving a rider a different motorcycle needs more authority than your account has.',
      ),
    ).toBeVisible();
    expect(await sent(PUT)[0]?.clone().json()).toEqual({
      service_date: DAY,
      status: 'CHECKED_IN',
      motorcycle_registration: 'GR-9999-21',
    });
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
  });
});

describe('the acts on a draft, and who may take them', () => {
  // Break caught: a reader offered the acts of planning, or a selection of parcels, because the page could read the run.
  it('offers a reader the run and none of the acts, and names no key', async () => {
    open(() => answer(runFixture()), ['dispatch.read']);
    await table();
    for (const name of [
      'Add parcels',
      'Assign a rider',
      'Release for calls',
      'Change the order',
      'Cancel this run',
      'Record the check-in',
      'Approve the load',
    ]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText(/dispatch\./)).toBeNull();
  });

  // Break caught: the parcels of one recipient taken off one at a time by default, or a removal sent with a reason the page made up when the catalogue has none.
  it('takes a whole visit off together for a reason of the catalogue, under the run’s version and a key', async () => {
    const visit = '00000000-0000-4000-8000-00000000cafe';
    let removed = false;
    // The read that follows the answer is held, so that the page is seen between the two: with an instant answer both land in one render and the answer alone is never drawn.
    let reading: (response: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => {
      reading = resolve;
    });
    const taken = () =>
      runFixture({
        stops: [
          stopFixture('a', { state: 'SKIPPED', skip_reason_code: 'STOP_REMOVED' }),
          stopFixture('b', { state: 'SKIPPED', skip_reason_code: 'STOP_REMOVED' }),
          stopFixture('c'),
        ],
      });
    const { user } = open(
      () =>
        removed
          ? held
          : answer(
              runFixture({
                stops: [
                  stopFixture('a', { visit_key: visit, recipient_parcel_count: 2 }),
                  stopFixture('b', { visit_key: visit, recipient_parcel_count: 2 }),
                  stopFixture('c'),
                ],
              }),
            ),
      PLANNER,
      {
        'GET /reason-definitions': () =>
          json(200, reasonsAnswer([{ code: 'WRONG_ROUND', label: 'Wrong round' }])),
        // What the API answers: the run without the checks.
        [`POST /delivery-runs/${RUN_ID}/remove-stop`]: () => {
          removed = true;
          return answer(editAnswerOf(taken()), 'v2');
        },
      },
    );
    await table();
    await user.click(screen.getByRole('checkbox', { name: `Select ${CODE.a}` }));
    // The whole visit is chosen with the parcel: the other parcel of the recipient is chosen too, and the one of another recipient is not.
    expect(screen.getByRole('checkbox', { name: `Select ${CODE.b}` })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: `Select ${CODE.c}` })).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Take 2 off the run' }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Take 2 parcels off the run?',
    });
    expect(within(question).getByRole('checkbox', { name: new RegExp(CODE.a) })).toBeChecked();
    expect(within(question).getByRole('checkbox', { name: new RegExp(CODE.b) })).toBeChecked();
    await user.selectOptions(
      await within(question).findByRole('combobox', { name: /Reason/ }),
      'WRONG_ROUND',
    );
    await user.click(within(question).getByRole('button', { name: 'Take off' }));

    expect(
      await screen.findByText('The parcels are taken off the run and stay in its history.'),
    ).toBeVisible();
    const post = sent(`POST /delivery-runs/${RUN_ID}/remove-stop`)[0];
    expect(post?.headers.get('If-Match')).toBe('"v1"');
    expect(post?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(await post?.clone().json()).toEqual({
      stop_ids: [STOP.a, STOP.b],
      reason_code: 'WRONG_ROUND',
    });

    // The answer is drawn at once, with the rows it changed marked and the checks unread; the read that follows is on its way.
    const marked = async (index: number) =>
      nth(within(await table()).getAllByRole('rowheader'), index)
        .closest('tr')
        ?.getAttribute('data-changed');
    expect(
      await screen.findByText('Reading what keeps the load from being approved…'),
    ).toBeVisible();
    expect(await marked(0)).toBe('true');
    expect(await marked(1)).toBe('true');
    expect(await marked(2)).toBeNull();

    // The read tells: it changes no row of its own, so the rows the act changed are still marked, and the parcels now say what the read found.
    reading(answer(taken(), 'v2'));
    await waitFor(() => {
      expect(screen.queryAllByText('Not read since the change')).toHaveLength(0);
    });
    expect(sent(READ)).toHaveLength(2);
    expect(await marked(0)).toBe('true');
    expect(await marked(1)).toBe('true');
    expect(await marked(2)).toBeNull();
  });

  // Break caught: a catalogue with no active reason hiding the way out of the act, or the act sent with a code the page wrote.
  it('says the parcel cannot be taken off yet when the catalogue has no reason, and sends nothing', async () => {
    const { user } = open(() => answer(runFixture()), PLANNER, {
      'GET /reason-definitions': () => json(200, []),
    });
    await table();
    await user.click(screen.getByRole('checkbox', { name: `Select ${CODE.a}` }));
    await user.click(screen.getByRole('button', { name: /Take 1 off the run/ }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Take this parcel off the run?',
    });
    expect(
      await within(question).findByText(
        'No reason is available for this action, so it cannot be done now.',
      ),
    ).toBeVisible();
    await user.click(within(question).getByRole('button', { name: 'Take off' }));
    expect(sent(`POST /delivery-runs/${RUN_ID}/remove-stop`)).toHaveLength(0);
    expect(within(question).queryByRole('combobox', { name: /Reason/ })).toBeNull();
  });
});

describe('the parcels moved to another draft, and the order they are worked in', () => {
  // Break caught: a move that named only this run's version, or that left the other run as it was read, or that sent again on the old version after a conflict.
  it('moves under both runs’ versions, tells a conflict as neither run changed, and reads both again', async () => {
    let refuse = true;
    let moved = false;
    const { user } = open(
      () =>
        moved ? answer(runFixture({ stops: [stopFixture('b')] }), 'v2') : answer(runFixture()),
      PLANNER,
      {
        'GET /delivery-runs': () =>
          json(200, {
            items: [
              {
                id: RUN_ID,
                code: 'ACC-DR-7KQ2MZ',
                state: 'DRAFT',
                service_date: DAY,
                responsible_hub_id: RUN_HUB_ID,
                assigned_rider_id: RIDER_ID,
                released_for_confirmation_at: null,
                parcel_count: 2,
              },
              {
                id: OTHER_RUN_ID,
                code: 'ACC-DR-9XM4TQ',
                state: 'DRAFT',
                service_date: DAY,
                responsible_hub_id: RUN_HUB_ID,
                assigned_rider_id: null,
                released_for_confirmation_at: null,
                parcel_count: 1,
              },
            ],
            next_page_token: null,
          }),
        [`GET /delivery-runs/${OTHER_RUN_ID}`]: () =>
          answer(
            runFixture({
              id: OTHER_RUN_ID,
              code: 'ACC-DR-9XM4TQ',
              assigned_rider_id: null,
              stops: [stopFixture('c')],
            }),
            'o1',
          ),
        [`POST /delivery-runs/${RUN_ID}/transfer-stops`]: () => {
          if (refuse) {
            refuse = false;
            return refusal(409, 'STATE_CONFLICT');
          }
          moved = true;
          return answer(editAnswerOf(runFixture({ stops: [stopFixture('b')] })), 'v2');
        },
      },
    );
    await table();
    await user.click(screen.getByRole('checkbox', { name: `Select ${CODE.a}` }));
    await user.click(screen.getByRole('button', { name: 'Move 1 to another run' }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Move this parcel to another run?',
    });
    await user.selectOptions(
      await within(question).findByRole('combobox', { name: /Move to/ }),
      OTHER_RUN_ID,
    );
    await waitFor(() => {
      expect(sent(`GET /delivery-runs/${OTHER_RUN_ID}`)).toHaveLength(1);
    });
    await user.click(within(question).getByRole('button', { name: 'Move the parcels' }));

    // The act is refused whole, and says so: neither run was changed.
    expect(
      await within(question).findByText(/Neither run was changed: read them again/),
    ).toBeVisible();
    const first = sent(`POST /delivery-runs/${RUN_ID}/transfer-stops`)[0];
    expect(first?.headers.get('If-Match')).toBe('"v1"');
    expect(await first?.clone().json()).toEqual({
      stop_ids: [STOP.a],
      target_run_id: OTHER_RUN_ID,
      target_etag: '"o1"',
    });

    // The record is read again, both runs of it, and what was chosen stays to be looked at.
    await user.click(within(question).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(sent(READ)).toHaveLength(2);
      expect(sent(`GET /delivery-runs/${OTHER_RUN_ID}`)).toHaveLength(2);
    });
    expect(within(question).getByRole('checkbox', { name: new RegExp(CODE.a) })).toBeChecked();
    await user.click(within(question).getByRole('button', { name: 'Move the parcels' }));
    // What the answer shows (the parcels were moved) and what the reads showed (both runs were read again) are told apart, the second only once both reads answered.
    expect(await screen.findByText('The parcels were moved.')).toBeVisible();
    expect(await screen.findByText('Both runs were read again.')).toBeVisible();
    expect(sent(`POST /delivery-runs/${RUN_ID}/transfer-stops`)).toHaveLength(2);

    // Neither run, nor the day's list that shows them, is left as it was read: the run the parcels left (its answer does not carry the checks) and the run they went to, and the list of drafts the move was
    // chosen from, are each asked for again.
    await waitFor(() => {
      expect(sent(READ)).toHaveLength(3);
      expect(sent(`GET /delivery-runs/${OTHER_RUN_ID}`)).toHaveLength(3);
      expect(sent('GET /delivery-runs')).toHaveLength(2);
    });
    expect(await table()).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: `Select ${CODE.a}` })).toBeNull();
  });

  // Break caught: the order the officer arranged thrown away by a refresh that found the run changed, or sent over the newer run without being looked at.
  it('keeps the order the officer arranged through a refresh that found the run changed, and sends it only when saved again', async () => {
    let version = 'v1';
    let stops: unknown[] = [stopFixture('a'), stopFixture('b')];
    const { user } = open(() => answer(runFixture({ stops }), version), PLANNER, {
      [`PUT /delivery-runs/${RUN_ID}/stops`]: (request) => {
        if (request.headers.get('If-Match') === '"v1"') {
          // Another officer added a parcel meanwhile.
          version = 'v2';
          stops = [stopFixture('a'), stopFixture('b'), stopFixture('c')];
          return refusal(409, 'STATE_CONFLICT');
        }
        return answer(
          runFixture({ stops: [stopFixture('b'), stopFixture('a'), stopFixture('c')] }),
          'v3',
        );
      },
    });
    await table();
    await user.click(screen.getByRole('button', { name: 'Change the order' }));
    const list = await screen.findByRole('list', { name: 'Order of the parcels' });
    const up = within(list).getAllByRole('button', { name: /up/i });
    await user.click(nth(up, 1));
    await user.click(screen.getByRole('button', { name: 'Save the order' }));
    const question = await screen.findByRole('alertdialog', { name: 'Save this order?' });
    await user.click(within(question).getByRole('button', { name: 'Save the order' }));
    expect(await within(question).findByText(/This run changed after you opened it/)).toBeVisible();
    expect(sent(`PUT /delivery-runs/${RUN_ID}/stops`)).toHaveLength(1);

    await user.click(within(question).getByRole('button', { name: 'Reload the record' }));
    expect(
      await screen.findByText(
        /The run changed while you were ordering the parcels\. Your order is kept/,
      ),
    ).toBeVisible();
    // The order the officer arranged is what is shown (the two they moved), with the parcel that came meanwhile after them; nothing was sent over the newer run.
    const names = within(await screen.findByRole('list', { name: 'Order of the parcels' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(names[0]).toContain(CODE.b);
    expect(names[1]).toContain(CODE.a);
    expect(names[2]).toContain(CODE.c);
    expect(sent(`PUT /delivery-runs/${RUN_ID}/stops`)).toHaveLength(1);

    await user.click(within(question).getByRole('button', { name: 'Save the order' }));
    expect(await screen.findByText('The order is saved.')).toBeVisible();
    const second = sent(`PUT /delivery-runs/${RUN_ID}/stops`)[1];
    expect(second?.headers.get('If-Match')).toBe('"v2"');
    expect(await second?.clone().json()).toEqual({ ordered_stop_ids: [STOP.b, STOP.a, STOP.c] });
  });
});

/**
 * **What the page says after parcels were moved to another draft (Batch 11, finding 07).** The answer of the move is the evidence that the parcels were moved, and the page says so first and says no more: that
 * both runs were read again is said only when each read has answered, a read that failed is told as a refresh that failed (the move stands and is never sent again), and a run whose checks were not read
 * offers no decision. A cache told to read again is no evidence that anything was read.
 */
describe('after parcels were moved to another draft', () => {
  const OFFICER = [...PLANNER, 'dispatch.run.dispatch'];
  const MOVE = `POST /delivery-runs/${RUN_ID}/transfer-stops`;
  const OTHER = `GET /delivery-runs/${OTHER_RUN_ID}`;
  const OTHER_CODE = 'ACC-DR-9XM4TQ';
  const otherRun = (stops: readonly unknown[]) =>
    runFixture({ id: OTHER_RUN_ID, code: OTHER_CODE, assigned_rider_id: null, stops });
  const BOTH_READ = 'Both runs were read again.';
  const OTHER_NOT_READ = new RegExp(
    `The run the parcels went to \\(${OTHER_CODE}\\) could not be read again just now, so this page cannot say what it holds`,
  );

  interface Reads {
    /** What the reads of this run after the move answer, the first read after the move being read 1. */
    readonly source?: (read: number) => Response | Promise<Response>;
    /** The same for the run the parcels went to. */
    readonly target?: (read: number) => Response | Promise<Response>;
  }

  /** A run to move a parcel out of, and a draft to move it to: every read after the move is answered as `reads` says. */
  function openForMove(reads: Reads = {}, released = false, extra: Record<string, Handler> = {}) {
    let moved = false;
    let sourceReads = 0;
    let targetReads = 0;
    const run = (stops: readonly unknown[], overrides: Record<string, unknown> = {}) =>
      runFixture({
        ...(released ? { released_for_confirmation_at: RELEASED } : {}),
        stops,
        ...overrides,
      });
    return open(
      () => {
        if (!moved) return answer(run([stopFixture('a'), stopFixture('b')]));
        sourceReads += 1;
        return (
          reads.source?.(sourceReads) ??
          answer(run([stopFixture('b')], { review_token: 'token-2' }), 'v2')
        );
      },
      released ? OFFICER : PLANNER,
      {
        'GET /delivery-runs': () =>
          json(200, {
            items: [
              {
                id: RUN_ID,
                code: 'ACC-DR-7KQ2MZ',
                state: 'DRAFT',
                service_date: DAY,
                responsible_hub_id: RUN_HUB_ID,
                assigned_rider_id: RIDER_ID,
                released_for_confirmation_at: null,
                parcel_count: 2,
              },
              {
                id: OTHER_RUN_ID,
                code: OTHER_CODE,
                state: 'DRAFT',
                service_date: DAY,
                responsible_hub_id: RUN_HUB_ID,
                assigned_rider_id: null,
                released_for_confirmation_at: null,
                parcel_count: 1,
              },
            ],
            next_page_token: null,
          }),
        [OTHER]: () => {
          if (!moved) return answer(otherRun([stopFixture('c')]), 'o1');
          targetReads += 1;
          return (
            reads.target?.(targetReads) ??
            answer(otherRun([stopFixture('c'), stopFixture('a')]), 'o2')
          );
        },
        [MOVE]: () => {
          moved = true;
          return answer(editAnswerOf(run([stopFixture('b')])), 'v2');
        },
        ...extra,
      },
    );
  }

  /** Chooses the first parcel, the other draft, and moves it. */
  async function moveAParcel(user: ReturnType<typeof open>['user']) {
    await table();
    await user.click(screen.getByRole('checkbox', { name: `Select ${CODE.a}` }));
    await user.click(screen.getByRole('button', { name: 'Move 1 to another run' }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Move this parcel to another run?',
    });
    await user.selectOptions(
      await within(question).findByRole('combobox', { name: /Move to/ }),
      OTHER_RUN_ID,
    );
    await waitFor(() => {
      expect(sent(OTHER)).toHaveLength(1);
    });
    await user.click(within(question).getByRole('button', { name: 'Move the parcels' }));
  }

  // Break caught (finding 07): "both runs were read again" announced off a cache told to read again, before either read had answered.
  it('says only that the parcels were moved while the runs are being read, and that they were read once they have been', async () => {
    let answerTheRead: (response: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => {
      answerTheRead = resolve;
    });
    const { user } = openForMove({ target: () => held });
    await moveAParcel(user);

    expect(await screen.findByText(/The parcels were moved/)).toBeVisible();
    // The run they went to has not answered: nothing says it was read.
    expect(screen.queryByText(/Both runs were read again/)).toBeNull();
    expect(await screen.findByText('Reading the runs again…')).toBeVisible();
    await waitFor(() => {
      expect(sent(OTHER)).toHaveLength(2);
    });

    answerTheRead(answer(otherRun([stopFixture('c'), stopFixture('a')]), 'o2'));

    expect(await screen.findByText(BOTH_READ)).toBeVisible();
    expect(screen.queryByText('Reading the runs again…')).toBeNull();
    expect(sent(MOVE)).toHaveLength(1);
  });

  // Break caught (finding 07): the read of the run the parcels went to that failed told as read, or as a failure of the move, or the move sent again to mend it.
  it('tells a failed read of the run they went to as a refresh that failed and not as a move that failed, never sends the move again, and reads that run again when asked', async () => {
    const { user } = openForMove({
      target: (read) =>
        read === 1
          ? refusal(500, 'INTERNAL_ERROR')
          : answer(otherRun([stopFixture('c'), stopFixture('a')]), 'o2'),
    });
    await moveAParcel(user);

    expect(await screen.findByText(/The parcels were moved/)).toBeVisible();
    expect(screen.queryByText(/Both runs were read again/)).toBeNull();
    expect(await screen.findByText(OTHER_NOT_READ)).toBeVisible();
    expect(
      screen.getByText(/The move itself is done, and nothing was moved a second time/),
    ).toBeVisible();
    // What went wrong with the read is told in the table's words, never the server's.
    expect(screen.getByText('This delivery run could not be loaded.')).toBeVisible();
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
    expect(screen.queryByText('Reading the runs again…')).toBeNull();
    expect(sent(MOVE)).toHaveLength(1);

    // The retry is a read of that run and nothing else: no second move, no read of this run.
    const readsOfThisRun = sent(READ).length;
    await user.click(screen.getByRole('button', { name: 'Read the other run again' }));

    expect(await screen.findByText(BOTH_READ)).toBeVisible();
    expect(screen.queryByText(OTHER_NOT_READ)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Read the other run again' })).toBeNull();
    expect(sent(OTHER)).toHaveLength(3);
    expect(sent(READ)).toHaveLength(readsOfThisRun);
    expect(sent(MOVE)).toHaveLength(1);
  });

  // Break caught: a retry that is told as done while its read failed again, or one that drops the failure it was asked for.
  it('keeps the failure and the way to read the run again when the read fails again', async () => {
    const { user } = openForMove({ target: () => refusal(500, 'INTERNAL_ERROR') });
    await moveAParcel(user);
    await screen.findByText(OTHER_NOT_READ);

    await user.click(screen.getByRole('button', { name: 'Read the other run again' }));

    await waitFor(() => {
      expect(sent(OTHER)).toHaveLength(3);
    });
    expect(await screen.findByText(OTHER_NOT_READ)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Read the other run again' })).toBeEnabled();
    expect(screen.queryByText(/Both runs were read again/)).toBeNull();
    expect(sent(MOVE)).toHaveLength(1);
  });

  // Break caught (finding 07): a run whose own read failed after the move told as read, with its approval on offer on checks nobody has read.
  it('tells a failed read of this run as a refresh that failed, keeps its decisions off, and is told as read once its checks are read', async () => {
    const { user } = openForMove(
      {
        source: (read) =>
          read === 1
            ? refusal(500, 'INTERNAL_ERROR')
            : answer(
                runFixture({
                  released_for_confirmation_at: RELEASED,
                  stops: [stopFixture('b')],
                  blockers: [],
                  review_token: 'token-2',
                }),
                'v2',
              ),
      },
      true,
    );
    await moveAParcel(user);

    expect(await screen.findByText(/The parcels were moved/)).toBeVisible();
    expect(await screen.findByText(/Your change was saved\./)).toBeVisible();
    expect(screen.queryByText(/Both runs were read again/)).toBeNull();
    expect(
      screen.getByText(
        'This run could not be read again after the move, so what keeps its load from being approved is not known yet.',
      ),
    ).toBeVisible();
    // What was not read is not nothing: no decision rests on it.
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    expect(sent(MOVE)).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Read the checks' }));

    expect(await screen.findByText(BOTH_READ)).toBeVisible();
    expect(screen.queryByText(/could not be read again after the move/)).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Approve the load' })).toBeEnabled();
    });
    expect(sent(MOVE)).toHaveLength(1);
  });

  // Break caught (finding 07): a read of this run's checks that failed again told as read, so that the page says it knows what keeps the load from being approved.
  it('keeps what was told of this run when the officer’s own read of its checks fails again', async () => {
    const { user } = openForMove(
      {
        source: (read) =>
          read <= 2
            ? refusal(500, 'INTERNAL_ERROR')
            : answer(
                runFixture({
                  released_for_confirmation_at: RELEASED,
                  stops: [stopFixture('b')],
                  blockers: [],
                  review_token: 'token-2',
                }),
                'v2',
              ),
      },
      true,
    );
    await moveAParcel(user);
    await screen.findByText(/Your change was saved\./);

    await user.click(screen.getByRole('button', { name: 'Read the checks' }));

    // The page's read before the move, the read after it that failed, and the officer's own that failed again.
    await waitFor(() => {
      expect(sent(READ)).toHaveLength(3);
    });
    expect(
      screen.getByText(
        'This run could not be read again after the move, so what keeps its load from being approved is not known yet.',
      ),
    ).toBeVisible();
    expect(screen.queryByText(/Both runs were read again/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    expect(sent(MOVE)).toHaveLength(1);
  });

  // Break caught: what was told of a move that stays on the page beside another act's notice, as if it were about that.
  it('is no longer told once another act has its own notice', async () => {
    const { user } = openForMove({}, false, {
      [`POST /delivery-runs/${RUN_ID}/release`]: () =>
        answer(
          editAnswerOf(
            runFixture({ released_for_confirmation_at: RELEASED, stops: [stopFixture('b')] }),
          ),
          'v3',
        ),
    });
    await moveAParcel(user);
    expect(await screen.findByText(BOTH_READ)).toBeVisible();

    await user.click(await screen.findByRole('button', { name: 'Release for calls' }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Release this run for calls?',
    });
    await user.click(within(question).getByRole('button', { name: 'Release for calls' }));

    expect(
      await screen.findByText(/The run is released: the rider can now call these recipients/),
    ).toBeVisible();
    expect(screen.queryByText(BOTH_READ)).toBeNull();
    expect(screen.queryByText(/The parcels were moved/)).toBeNull();
  });
});

/**
 * **A number typed into the words of a parcel is drawn nowhere** (B9-07). The staff read of a run carries the name, the address, the landmark and the notes a person wrote on a parcel; the judge masks a number in
 * them (`mask-numbers.ts`), so the page, its dialogs and the labels of its controls are built on text that has none. A code, an ordinary address and what the server says differs are as the server gave them.
 */
describe('a number typed into the words of a parcel, on the page and in its dialogs', () => {
  const SLASHES = 'Ama 024/412/3456';
  /** The ten digits of the number, with up to six other characters between any two: however it was written, it is found. */
  const THE_NUMBER = /0\D{0,6}2\D{0,6}4\D{0,6}4\D{0,6}1\D{0,6}2\D{0,6}3\D{0,6}4\D{0,6}5\D{0,6}6/;
  const withNumbers = () =>
    runFixture({
      stops: [
        stopFixture('a', {
          card: cardFixture('a', {
            recipient_name: SLASHES,
            sender_name: 'Sender 024    412   3456',
            destination: {
              address: '12 Palm Road 024    412   3456',
              landmark: 'Near 024/412/3456',
            },
            refined_location_note: 'Back door 024    412   3456',
          }),
          original: {
            recipient_name: 'Kofi 024    412   3456',
            recipient_phone: SOME_NUMBER,
            destination: { address: 'Old Road 024/412/3456', landmark: 'By 024/412/3456' },
          },
          differences: ['RECIPIENT_NAME', 'DESTINATION', 'RECIPIENT_PHONE'],
        }),
        stopFixture('b', {
          card: cardFixture('b', { destination: { address: '10 Oxford Street, Osu' } }),
        }),
      ],
    });

  // Break caught: a number typed into a name, an address or a landmark drawn whole on the page, in a card, in the label of a control or in the label the officer is told the parcel was written with, because only the number's own field was left out.
  it('is masked in the rows, the cards and what the label said, while a code, an ordinary address and the differences stay as the server gave them', async () => {
    open(() => answer(withNumbers()));
    const rows = within(await table()).getAllByRole('rowheader');
    expect(rows[0]).toHaveTextContent('Ama *******456');
    expect(document.body.innerHTML).not.toMatch(THE_NUMBER);
    expect(document.body.textContent).toContain('12 Palm Road *******456');
    // What the label said, as the server's differences name them: the words are the label's, with the number masked in them, and the difference that is only the number's says so.
    expect(screen.getByText('The label said Kofi *******456.')).toBeVisible();
    expect(screen.getByText('The label said Old Road *******456.')).toBeVisible();
    expect(screen.getByText('The recipient’s number differs from the label’s.')).toBeVisible();
    // An ordinary address and the code of an order are not touched.
    expect(screen.getByText('10 Oxford Street, Osu')).toBeVisible();
    expect(within(nth(rows, 1)).getByRole('link', { name: CODE.b })).toBeVisible();
  });

  // Break caught: the cards of a narrow room built from the raw fields, so that the number a person typed shows on a phone and not on a desk.
  it('is masked in the cards of a narrow room', async () => {
    narrowRoom();
    open(() => answer(withNumbers()));
    expect(await screen.findByRole('heading', { level: 2, name: CODE.a })).toBeVisible();
    expect(document.body.innerHTML).not.toMatch(THE_NUMBER);
    expect(document.body.textContent).toContain('Ama *******456');
  });

  // Break caught: the label of a parcel in a question (taking it off, moving it, ordering it) built from the raw name, so that the dialog draws what the page no longer does.
  it('is masked in the question of taking a parcel off, of moving it, and in the order the parcels are worked in', async () => {
    const { user } = open(() => answer(withNumbers()), PLANNER, {
      'GET /reason-definitions': () =>
        json(200, reasonsAnswer([{ code: 'WRONG_ROUND', label: 'Wrong round' }])),
      'GET /delivery-runs': () => json(200, { items: [], next_page_token: null }),
    });
    await table();
    await user.click(screen.getByRole('checkbox', { name: `Select ${CODE.a}` }));

    await user.click(screen.getByRole('button', { name: 'Take 1 off the run' }));
    const take = await screen.findByRole('alertdialog', { name: 'Take this parcel off the run?' });
    expect(
      within(take).getByRole('checkbox', { name: `${CODE.a} · Ama *******456` }),
    ).toBeChecked();
    expect(document.body.innerHTML).not.toMatch(THE_NUMBER);
    await user.click(within(take).getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('button', { name: 'Move 1 to another run' }));
    const move = await screen.findByRole('alertdialog', {
      name: 'Move this parcel to another run?',
    });
    expect(
      within(move).getByRole('checkbox', { name: `${CODE.a} · Ama *******456` }),
    ).toBeChecked();
    expect(document.body.innerHTML).not.toMatch(THE_NUMBER);
    await user.click(within(move).getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('button', { name: 'Change the order' }));
    const order = await screen.findByRole('list', { name: 'Order of the parcels' });
    expect(order).toHaveTextContent(`${CODE.a} · Ama *******456`);
    expect(document.body.innerHTML).not.toMatch(THE_NUMBER);
  });

  // Break caught: the parcels offered to add built from a pool read that the judge of the pool did not mask, so that the question of adding draws what the run's page does not.
  it('is masked in the parcels of the pool offered to add', async () => {
    const { user } = open(() => answer(withNumbers()), PLANNER, {
      'GET /ready-pool': () =>
        json(
          200,
          poolPage([
            poolItem({
              letter: 'x',
              name: SLASHES,
              landmark: 'Near 024/412/3456',
              note: 'Door 024    412   3456',
            }),
          ]),
        ),
    });
    await table();
    await user.click(screen.getByRole('button', { name: 'Add parcels' }));
    const add = await screen.findByRole('alertdialog', { name: 'Add parcels to this run?' });
    expect(
      await within(add).findByRole('checkbox', { name: /ACC-OR-XXX222 · Ama \*{7}456 · Osu/ }),
    ).toBeVisible();
    expect(document.body.innerHTML).not.toMatch(THE_NUMBER);
  });
});

describe('a narrow screen', () => {
  // Break caught: the parcels of the run lost on a phone, or drawn with the facts of the table's columns missing.
  it('draws each parcel as a card with its call, its place and what it may collect', async () => {
    narrowRoom();
    open(() => answer(runFixture()));
    expect(await screen.findByRole('heading', { level: 2, name: CODE.a })).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: CODE.b })).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Parcels of the run' })).toBeNull();
    expect(screen.getAllByText('Confirmed').length).toBeGreaterThan(0);
    expect(screen.getAllByText('GH₵35.00').length).toBeGreaterThan(0);
  });
});

describeInterfaceStates('the delivery run page', {
  loading: {
    test: async () => {
      open(() => new Promise<Response>(() => undefined));
      expect(await screen.findByText('Loading the delivery run…')).toBeVisible();
    },
  },
  empty: {
    test: async () => {
      open(() =>
        answer(
          runFixture({ stops: [], parcel_count: 0, visit_count: 0, possible_collection_minor: 0 }),
        ),
      );
      expect(
        await screen.findByText('This run has no parcel. Add parcels from the pool.'),
      ).toBeVisible();
    },
  },
  'validation error': {
    test: async () => {
      const { user } = open(() => answer(runFixture()), PLANNER, {
        'GET /reason-definitions': () =>
          json(200, reasonsAnswer([{ code: 'WRONG_ROUND', label: 'Wrong round' }])),
      });
      await table();
      await user.click(screen.getByRole('checkbox', { name: `Select ${CODE.a}` }));
      await user.click(screen.getByRole('button', { name: /Take 1 off the run/ }));
      const question = await screen.findByRole('alertdialog', {
        name: 'Take this parcel off the run?',
      });
      await user.click(within(question).getByRole('button', { name: 'Take off' }));
      expect(await within(question).findByText('Choose a reason.')).toBeVisible();
    },
  },
  error: {
    test: async () => {
      open(() => refusal(500, 'INTERNAL_ERROR'));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'This delivery run could not be loaded.',
      );
      expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
    },
  },
  retry: {
    test: async () => {
      let attempts = 0;
      const { user } = open(() => {
        attempts += 1;
        return attempts === 1 ? refusal(500, 'INTERNAL_ERROR') : answer(runFixture());
      });
      await user.click(await screen.findByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('heading', { level: 1, name: 'ACC-DR-7KQ2MZ' })).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      const { user } = open(() => answer(runFixture({ assigned_rider_id: null })), PLANNER, {
        [`POST /delivery-runs/${RUN_ID}/assign-rider`]: () => refusal(409, 'STATE_CONFLICT'),
        'GET /ops/riders': () =>
          json(200, {
            items: [riderFixture({ id: RIDER_ID, full_name: 'Kofi Rider' })],
            next_page_token: null,
          }),
      });
      await user.click(await screen.findByRole('button', { name: 'Assign a rider' }));
      const question = await screen.findByRole('alertdialog', { name: 'Assign this rider?' });
      await user.click(await within(question).findByRole('button', { name: 'Choose: Kofi Rider' }));
      await user.click(within(question).getByRole('button', { name: 'Assign the rider' }));
      expect(
        await within(question).findByText(/This run changed after you opened it/),
      ).toBeVisible();
      expect(within(question).getByRole('button', { name: 'Reload the record' })).toBeVisible();
    },
  },
  success: {
    test: async () => {
      const { user } = open(() => answer(runFixture({ assigned_rider_id: null })), PLANNER, {
        [`POST /delivery-runs/${RUN_ID}/assign-rider`]: (request) => {
          expect(request.headers.get('Idempotency-Key')).toBeNull();
          return answer(runFixture(), 'v2');
        },
        'GET /ops/riders': () =>
          json(200, {
            items: [riderFixture({ id: RIDER_ID, full_name: 'Kofi Rider' })],
            next_page_token: null,
          }),
      });
      await user.click(await screen.findByRole('button', { name: 'Assign a rider' }));
      const question = await screen.findByRole('alertdialog', { name: 'Assign this rider?' });
      await user.click(await within(question).findByRole('button', { name: 'Choose: Kofi Rider' }));
      await user.click(within(question).getByRole('button', { name: 'Assign the rider' }));
      expect(
        await screen.findByText('The rider is assigned. Nothing was sent to anyone.'),
      ).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open(() => refusal(403, 'PERMISSION_DENIED'), ['dispatch.read']);
      expect(
        await screen.findByText(
          'Your account can’t see delivery runs. Ask an administrator for access.',
        ),
      ).toBeVisible();
    },
  },
});
