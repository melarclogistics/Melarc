import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  APPLY_KEYS,
  ORDER_A,
  SENDER_KEYS,
  VERSION_A,
  VERSION_B,
  WORK_KEYS,
  attempt,
  confirmationApi,
  contactsList,
  deliveryDay,
  exception,
  fullCard,
  reasonsAnswer,
  record,
} from '../../../../test-support/confirmation-fixture';
import {
  installFakeApi,
  json,
  type FakeApi,
  type Handler,
} from '../../../../test-support/fake-api';
import { renderApp } from '../../../../test-support/render-app';
import { etag, refusal } from '../../../../test-support/staff-api';
import { CALL_WORDS, MORNING_WORDS } from '../../../../platform/problem/dispatch-copy';

/**
 * `/pre-dispatch-confirmation/{orderId}` (`getRecipientConfirmation` and its acts; SLICE-002, E2, R2 with R6 inside it). The authorised record of one parcel's call: the number to dial, the caller and
 * the takeover as the read gives them, the four outcomes none first, a call that names the version it was about, the morning text with no blind resend, the sender's answer and the corrected number applied
 * only by the officer who may change the order, and each act offered only to the session that holds its key.
 */
const RECORD = `GET /orders/${ORDER_A}/confirmation`;
const CONTACTS = `GET /orders/${ORDER_A}/contacts`;
const EXCEPTION = `GET /orders/${ORDER_A}/contact-exceptions`;
const REASONS = 'GET /reason-definitions';
const ATTEMPT = `POST /orders/${ORDER_A}/confirmation/attempts`;
const CLAIM = `POST /orders/${ORDER_A}/confirmation/claim`;
const SMS = `POST /orders/${ORDER_A}/pre-delivery-sms`;
const ORDER = `GET /orders/${ORDER_A}`;
const CORRECT = `POST /orders/${ORDER_A}/recipient-correction`;
const INSTRUCTION = `POST /orders/${ORDER_A}/contact-instructions`;
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTRUCTION_ID = 'c1c2c3c4-d1d2-4e1e-8f1f-a1a2a3a4a5a6';

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  keys: readonly string[] = WORK_KEYS,
  handlers: Record<string, Handler> = {},
  state: Record<string, unknown> = {},
) {
  api = installFakeApi(
    confirmationApi(keys, {
      [RECORD]: () => json(200, record(state)),
      [CONTACTS]: () => contactsList(),
      [REASONS]: reasonsAnswer,
      ...handlers,
    }),
  );
  return renderApp(`/pre-dispatch-confirmation/${ORDER_A}`);
}

const sent = (route: string) =>
  api.requests.filter(
    (request) =>
      `${request.method} ${new URL(request.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );
const bodyOf = async (route: string, index = -1): Promise<unknown> =>
  (await sent(route).at(index)?.clone().json()) as unknown;
const page = async (): Promise<void> => {
  await screen.findByRole('heading', { level: 1, name: 'ACC-OR-7KQ2MZ' });
};
const alertSaying = async (text: string | RegExp): Promise<void> => {
  await waitFor(() => {
    expect(
      screen
        .getAllByRole('alert')
        .map((each) => each.textContent)
        .join(' '),
    ).toMatch(text);
  });
};

describe('the call of a parcel', () => {
  // Break caught: a call opened from a delivery run that has no way back to the run, so that the officer loses the blockers they were working down.
  it('goes back to the delivery run it was opened from, and to the queue', async () => {
    api = installFakeApi(
      confirmationApi(WORK_KEYS, {
        [RECORD]: () => json(200, record()),
        [CONTACTS]: () => contactsList(),
        [REASONS]: reasonsAnswer,
      }),
    );
    renderApp(`/pre-dispatch-confirmation/${ORDER_A}?run=6f708192-a3b4-4f20-8b4c-5d6e7f8091a2`);
    await page();
    expect(screen.getByRole('link', { name: 'Back to the delivery run' })).toHaveAttribute(
      'href',
      '/delivery-runs/6f708192-a3b4-4f20-8b4c-5d6e7f8091a2',
    );
    expect(screen.getByRole('link', { name: 'Back to recipient confirmation' })).toHaveAttribute(
      'href',
      '/pre-dispatch-confirmation',
    );
  });

  it('shows the number to dial on this record only, the facts of the day, and every call kept', async () => {
    open(
      WORK_KEYS,
      {},
      {
        state: 'ATTEMPTED_NO_ANSWER',
        confirmation_attempts: [
          attempt(),
          attempt({
            attempt_id: 'b1b2b3b4-c1c2-4d1d-8e1e-f1f2f3f4f5f6',
            performed_by_actor_type: 'RIDER',
            superseded: true,
            attempted_at: '2026-12-19T07:10:00.000Z',
            reason_label: 'Went to voicemail',
            reason_code: 'WENT_TO_VOICEMAIL',
          }),
        ],
        delivery_day: deliveryDay({ call_required: true, carry_paths: ['REACHED_BY_OPS'] }),
      },
    );
    await page();
    expect(await screen.findByText('+233240123567')).toBeVisible();
    expect(screen.getByText('The rider still has to call on the delivery day.')).toBeVisible();
    expect(screen.getByText(/A carry is offered: The office reached the recipient/)).toBeVisible();
    // A call about earlier details is kept and said, and counts for nothing.
    expect(
      screen.getByText(/This call was about earlier details, so it counts for nothing now/),
    ).toBeVisible();
    expect(screen.getByText('Not reached: No answer')).toBeVisible();
  });

  // Break caught: a takeover shown as the rider's call, a person's name made up, or the assigned rider taken for the caller.
  it('says who is calling as the read gives it, and takes the call over only when the officer says so', async () => {
    const { user } = open(
      WORK_KEYS,
      {
        [CLAIM]: () =>
          json(200, {
            order_ids: [ORDER_A],
            actor_type: 'OPS',
            claimed_at: '2026-12-19T08:40:00.000Z',
            expires_at: '2026-12-19T08:50:00.000Z',
            takeover: true,
          }),
      },
      {
        current_caller: {
          actor_type: 'RIDER',
          actor_id: 'd1d2d3d4-e1e2-4f1f-8a1a-b1b2b3b4b5b6',
          mine: false,
          claimed_at: '2026-12-19T08:30:00.000Z',
          expires_at: '2026-12-19T08:40:00.000Z',
          takeover: false,
        },
      },
    );
    await page();
    expect(await screen.findByText('The rider is calling.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Take the call over' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Take this call over?' });
    expect(
      within(dialog).getByText(/does not replace the rider’s call on the delivery day/),
    ).toBeVisible();
    expect(sent(CLAIM)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Take the call over' }));
    await waitFor(() => {
      expect(sent(CLAIM)).toHaveLength(1);
    });
    expect(await bodyOf(CLAIM)).toEqual({ takeover: true });
    // No key: a claim says the same when asked twice.
    expect(sent(CLAIM)[0]?.headers.get('Idempotency-Key')).toBeNull();
  });

  // Break caught: the four outcomes ranked, a reason list written in the page, a delivery time offered, or the call sent without the version it was about.
  it('records a call that did not get through with a reason from the catalogue, under a key, about the version it read', async () => {
    const { user } = open(WORK_KEYS, {
      [ATTEMPT]: () =>
        json(201, record({ state: 'ATTEMPTED_NO_ANSWER', contact_version: VERSION_A })),
    });
    await page();
    const outcomes = within(
      screen.getByRole('group', { name: /How did the call go/ }),
    ).getAllByRole('radio');
    expect(outcomes.map((each) => (each as HTMLInputElement).labels?.[0]?.textContent)).toEqual([
      'Confirmed',
      'Asked for another day',
      'Gave another address',
      'No arrangement agreed',
      'Not reached',
    ]);
    // Nothing is chosen for the officer and there is no place to offer a time.
    expect(outcomes.some((each) => (each as HTMLInputElement).checked)).toBe(false);
    expect(screen.queryByLabelText(/time/i)).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'Not reached' }));
    await user.click(screen.getByRole('button', { name: 'Record the call' }));
    expect(await screen.findByText('Choose why the call did not get through.')).toBeVisible();
    expect(sent(ATTEMPT)).toHaveLength(0);
    await user.selectOptions(
      await screen.findByLabelText(/Why it did not get through/),
      'NO_ANSWER',
    );
    await user.click(screen.getByRole('button', { name: 'Record the call' }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf(ATTEMPT)).toEqual({
      contact_version: VERSION_A,
      outcome: 'unreachable',
      reason_code: 'NO_ANSWER',
    });
    expect(sent(ATTEMPT)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
    expect(await screen.findByText(/The call is recorded/)).toBeVisible();
    // The reasons were asked of the catalogue for this checkpoint, in one read.
    const asked = sent(REASONS);
    expect(asked).toHaveLength(1);
    expect(new URL(asked[0]?.url ?? 'http://x/').searchParams.get('checkpoint')).toBe(
      'PRE_DISPATCH',
    );
    expect(new URL(asked[0]?.url ?? 'http://x/').searchParams.get('domain')).toBe(
      'RECIPIENT_CONTACT',
    );
  });

  // Break caught: a call the server kept as history left in the form (B9-02), to be sent again as a new call about details it was not about, or a new call recorded without a look at the new details.
  // (This test said the opposite until Batch 10: that the form kept what was typed after the refusal. A call the server has recorded as history is answered, so it is cleared; `CallSection.test.tsx` holds the rest.)
  it('clears a call the server kept as history, says so, and calls again about the new version only after a read', async () => {
    let versions = 0;
    const { user } = open(WORK_KEYS, {
      [RECORD]: () => {
        versions += 1;
        return json(
          200,
          versions === 1
            ? record({ contact_version: VERSION_A })
            : record({
                contact_version: VERSION_B,
                card: fullCard({ recipient_phone: '+233244999888' }),
              }),
        );
      },
      [ATTEMPT]: () => refusal(409, 'STATE_CONFLICT', { rule: 'contact_superseded' }),
    });
    await page();
    await user.click(screen.getByRole('radio', { name: 'Confirmed' }));
    await user.type(
      screen.getByRole('textbox', { name: /^Note/ }),
      'The recipient confirmed by voice',
    );
    await user.click(screen.getByRole('button', { name: 'Record the call' }));
    await alertSaying(/The details changed while you were calling. This call was kept as history/);
    // It was answered: nothing of it is left to be sent again.
    expect(screen.queryByRole('textbox', { name: /^Note/ })).toBeNull();
    expect(screen.getAllByRole('radio').some((each) => (each as HTMLInputElement).checked)).toBe(
      false,
    );
    await user.click(screen.getByRole('button', { name: 'Read the record again' }));
    expect(await screen.findByText('+233244999888')).toBeVisible();
    api.on(ATTEMPT, () => json(201, record({ contact_version: VERSION_B })));
    await user.click(screen.getByRole('radio', { name: 'Confirmed' }));
    await user.click(screen.getByRole('button', { name: 'Record the call' }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(2);
    });
    expect(await bodyOf(ATTEMPT)).toEqual({ contact_version: VERSION_B, outcome: 'confirmed' });
  });

  // Break caught: an agreement the recipient made in one call sent as a second confirmation, a received time promised, an amount worked out by the page, or a route told reached for a place the call did not change.
  it('records what was agreed in one call: the receiver, the place it may be left and the amount, and no time and no route', async () => {
    const { user } = open(WORK_KEYS, {
      [ATTEMPT]: () => json(201, record({ state: 'CONFIRMED' })),
    });
    await page();
    await user.click(screen.getByRole('radio', { name: 'Confirmed' }));
    await user.type(
      screen.getByRole('textbox', { name: /Where it may be left/ }),
      'Reception of the office',
    );
    await user.type(screen.getByRole('textbox', { name: /name$/ }), 'Esi Owusu');
    await user.type(screen.getByRole('textbox', { name: /number$/ }), '0244000111');
    await user.type(
      screen.getByRole('textbox', { name: /amount the recipient was told/i }),
      '35.5',
    );
    // A quote is not a consent: the figure is sent as agreed only with the officer's yes.
    await user.click(screen.getByRole('radio', { name: 'Yes, they agreed to pay it' }));
    // A confirmed call has no changed place, so it has no route to say is reached.
    expect(
      screen.queryByRole('checkbox', { name: /can be reached on the day’s route/ }),
    ).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Record the call' }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf(ATTEMPT)).toEqual({
      contact_version: VERSION_A,
      outcome: 'confirmed',
      refined_location_note: 'Reception of the office',
      agreement: {
        agreed_by: 'RECIPIENT',
        receiver: { name: 'Esi Owusu', phone: '0244000111' },
        amount_due_minor: 3550,
      },
    });
  });

  it('asks for a day and no time when the recipient asks for another day', async () => {
    const { user } = open(WORK_KEYS);
    await page();
    await user.click(screen.getByRole('radio', { name: 'Asked for another day' }));
    expect(screen.getByText('A day, not a time: Melarc offers no delivery time.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Record the call' }));
    expect(await screen.findByText('Enter the day the recipient asked for.')).toBeVisible();
    expect(sent(ATTEMPT)).toHaveLength(0);
  });

  // Break caught (E5): the way to the two screens of the parcel's place and day missing from the call, or drawn for a session that may not open them (the screen would refuse it, and the link would
  // promise what the session cannot do).
  it('links to the requests to change the place and to the days promised', async () => {
    open(SENDER_KEYS, { [EXCEPTION]: () => json(200, exception()) });
    await page();
    expect(screen.getByRole('link', { name: 'Requests to change the place' })).toHaveAttribute(
      'href',
      `/orders/${ORDER_A}/delivery-location-change`,
    );
    expect(
      screen.getByRole('link', { name: 'The days promised, and moving the day' }),
    ).toHaveAttribute('href', `/orders/${ORDER_A}/delivery-commitment`);
  });

  it('offers the days promised only to a session that holds the key to read them', async () => {
    open(WORK_KEYS);
    await page();
    expect(screen.getByRole('link', { name: 'Requests to change the place' })).toBeVisible();
    expect(
      screen.queryByRole('link', { name: 'The days promised, and moving the day' }),
    ).toBeNull();
  });

  it('is a reading only for an officer without the key of the calls', async () => {
    open(['dispatch.read']);
    await page();
    expect(await screen.findByText('+233240123567')).toBeVisible();
    expect(screen.getByText(/Your account can’t work the calls to recipients/)).toBeVisible();
    expect(screen.queryByRole('radio', { name: 'Confirmed' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send the text now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a contact' })).toBeNull();
  });
});

describe('the delivery text on the record', () => {
  // Break caught (Batch 14, 05): the early send offered for a text of a draft of a later day because it reads "not due yet", as a text of today before the hub's time does; the server refuses it, and the page offered
  // what it could not do. The offer is the server's decision (`may_send_now`), never the word, the browser's clock or the hub's time.
  it('does not offer an early send for a text of a later day, though it reads not due, and says it goes on its own day', async () => {
    open(
      WORK_KEYS,
      {},
      { morning_notice: { service_date: '2026-12-22', state: 'NOT_DUE', may_send_now: false } },
    );
    await page();
    expect(await screen.findByText('Not due yet')).toBeVisible();
    expect(screen.getByText(MORNING_WORDS.laterDay)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Send the text now' })).toBeNull();
  });

  it('offers it for a text of today that reads not due as well, when the server says it may go now', async () => {
    open(
      WORK_KEYS,
      {},
      { morning_notice: { service_date: '2026-12-19', state: 'NOT_DUE', may_send_now: true } },
    );
    await page();
    expect(await screen.findByText('Not due yet')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Send the text now' })).toBeVisible();
    expect(screen.queryByText(MORNING_WORDS.laterDay)).toBeNull();
  });

  // The offer needs the key of the calls as well as the server's word: a reader is told the text and offered no send.
  it('offers no send to a session without the key of the calls, whatever the server says of the parcel', async () => {
    open(
      ['dispatch.read'],
      {},
      { morning_notice: { service_date: '2026-12-19', state: 'NOT_DUE', may_send_now: true } },
    );
    await page();
    expect(await screen.findByText('Not due yet')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Send the text now' })).toBeNull();
  });

  // Break caught: a missed text told as waiting, a blind resend, or an early send that says it arrived.
  it('tells what the text is and sends it early once, never again', async () => {
    const { user } = open(WORK_KEYS, {
      [SMS]: () => json(200, { service_date: '2026-12-19', state: 'QUEUED', may_send_now: false }),
    });
    await page();
    expect(await screen.findByText('Due: it goes at the next check')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Send the text now' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Send the delivery text now?' });
    await user.click(within(dialog).getByRole('button', { name: 'Send the text' }));
    await waitFor(() => {
      expect(sent(SMS)).toHaveLength(1);
    });
    expect(sent(SMS)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
  });

  it('offers no send for a text already decided, and says what to do for a missed one', async () => {
    open(
      WORK_KEYS,
      {},
      { morning_notice: { service_date: '2026-12-19', state: 'MISSED', may_send_now: false } },
    );
    await page();
    expect(await screen.findByText('Missed: no text went')).toBeVisible();
    expect(
      screen.getByText('Tell the recipient yourself on the call: no text reached them.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Send the text now' })).toBeNull();
  });

  it('says what an early send was refused for and what comes next', async () => {
    const { user } = open(WORK_KEYS, {
      [SMS]: () => refusal(409, 'STATE_CONFLICT', { rule: 'not_on_a_run' }),
    });
    await page();
    await user.click(await screen.findByRole('button', { name: 'Send the text now' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Send the delivery text now?' });
    await user.click(within(dialog).getByRole('button', { name: 'Send the text' }));
    expect(
      await within(dialog).findByText(
        'The parcel is not on a run for today, so no text can go. Put it on a run first.',
      ),
    ).toBeVisible();
  });
});

/**
 * **The delivery text of a hub that has set no time** (`NOT_CONFIGURED`; SLICE-002, Batch 12, finding F3). Nothing is sent by itself while no time is set, and an officer may still ask for the text
 * (settings: `delivery_morning_sms_time`): the request does not look at the hub's time, only at what holds the parcel back (migration 0237, `request_morning_notice`). The record tells the hub's time before it
 * judges what holds the parcel back, so it does not say that the text can go: **the page offers the request in words that claim nothing, sends the same request as for any text that waits, and tells what the
 * answer says in the refusal's own words.** It promises no scheduled send, and the one text a parcel has for a day is the server's.
 */
describe('the delivery text of a hub that has set no time', () => {
  const NOT_CONFIGURED = {
    service_date: '2026-12-19',
    state: 'NOT_CONFIGURED',
    may_send_now: true,
  };
  const DUE = { service_date: '2026-12-19', state: 'DUE', may_send_now: true };
  const QUEUED = { service_date: '2026-12-19', state: 'QUEUED', may_send_now: false };
  const ask = async (user: ReturnType<typeof open>['user']): Promise<HTMLElement> => {
    await user.click(await screen.findByRole('button', { name: 'Send the text now' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Send the delivery text now?' });
    await user.click(within(dialog).getByRole('button', { name: 'Send the text' }));
    return dialog;
  };
  const shapeOf = async (request: Request | undefined) => ({
    method: request?.method,
    path: request === undefined ? undefined : new URL(request.url).pathname,
    key: request?.headers.get('Idempotency-Key') ?? '',
    body: request === undefined ? undefined : await request.clone().text(),
  });

  // Break caught (finding F3): a hub with no time offered no early send at all, so that "an officer may still send one early" could not be done from the portal; or one offered with a promise of a scheduled send.
  it('offers the early send, says that nothing goes by itself, and keeps the words it had', async () => {
    const { user } = open(
      WORK_KEYS,
      { [SMS]: () => json(200, QUEUED) },
      { morning_notice: NOT_CONFIGURED },
    );
    await page();
    // The words that were there stay: the state, and what to do about the hub's time.
    expect(await screen.findByText('No time is set for the hub')).toBeVisible();
    expect(screen.getByText('Ask for the hub’s time to be set.')).toBeVisible();
    // What is new: nothing goes by itself, and the officer may ask. It claims nothing of this parcel.
    expect(screen.getByText(MORNING_WORDS.notConfigured.nothingByItself)).toBeVisible();
    expect(screen.getByText(MORNING_WORDS.notConfigured.maySend)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Send the text now' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Send the delivery text now?' });
    // The question says that it goes once, and promises no check: with no time set there is none to send it.
    expect(within(dialog).getByText(MORNING_WORDS.notConfigured.consequence)).toBeVisible();
    expect(dialog).not.toHaveTextContent(/next check/);
    await user.click(within(dialog).getByRole('button', { name: 'Send the text' }));
    await waitFor(() => {
      expect(sent(SMS)).toHaveLength(1);
    });
    expect(document.body.textContent).not.toMatch(
      /\b(next check|at the next|by the schedule|automatically)\b/i,
    );
  });

  // Break caught (finding F3): the request of a hub with no time made differently from the one of a hub that has one (a body, a version, another key), so that the server's one text for the day and its guards are not the same.
  it.each([
    ['has set no time', NOT_CONFIGURED],
    ['has set a time and the text is due', DUE],
  ])('asks for the text in one way when the hub %s', async (_name, notice) => {
    const { user } = open(
      WORK_KEYS,
      { [SMS]: () => json(200, QUEUED) },
      { morning_notice: notice },
    );
    await page();
    await ask(user);
    await waitFor(() => {
      expect(sent(SMS)).toHaveLength(1);
    });
    expect(await shapeOf(sent(SMS)[0])).toEqual({
      method: 'POST',
      path: `/api/v1/orders/${ORDER_A}/pre-delivery-sms`,
      key: expect.stringMatching(KEY) as unknown,
      body: '',
    });
  });

  // Break caught (finding F3): a refusal of the early send worded as a promise, as the general conflict, or not at all, for a hub with no time.
  it.each([
    [
      'not_on_a_run',
      'The parcel is not on a run for today, so no text can go. Put it on a run first.',
    ],
    ['not_doorstep', 'This parcel is not for a doorstep delivery, so no text can go.'],
    [
      'awaits_ops',
      'The call needs the office, so no text can go. Settle what the recipient asked first.',
    ],
  ])('tells the refusal %s in its own words', async (rule, words) => {
    const { user } = open(
      WORK_KEYS,
      { [SMS]: () => refusal(409, 'STATE_CONFLICT', { rule }) },
      { morning_notice: NOT_CONFIGURED },
    );
    await page();
    const dialog = await ask(user);
    expect(await within(dialog).findByText(words)).toBeVisible();
    // Nothing was sent, and nothing is said to go later: the offer stays for the next ask.
    expect(dialog).not.toHaveTextContent(/next check|changed after you opened it/);
    expect(screen.getByRole('button', { name: 'Send the text now' })).toBeVisible();
  });

  // Break caught (finding F3): the early send offered to an officer who does not hold the key of the calls, or the fact that nothing goes by itself kept from the officer who may only read.
  it('offers no send to an officer without the key of the calls, and still says that nothing goes by itself', async () => {
    open(['dispatch.read'], {}, { morning_notice: NOT_CONFIGURED });
    await page();
    expect(await screen.findByText(MORNING_WORDS.notConfigured.nothingByItself)).toBeVisible();
    expect(screen.queryByText(MORNING_WORDS.notConfigured.maySend)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send the text now' })).toBeNull();
  });

  // Break caught (finding F3): a text asked for early that does not stand for the day: the send offered again once the notice exists (a second text), or the notice told as it was before the request.
  it('is one text for the day: once it is asked for, the page tells the notice as it stands and offers the send no more', async () => {
    let asked = false;
    const { user } = open(WORK_KEYS, {
      [RECORD]: () => json(200, record({ morning_notice: asked ? QUEUED : NOT_CONFIGURED })),
      [SMS]: () => {
        asked = true;
        return json(200, QUEUED);
      },
    });
    await page();
    await ask(user);
    await waitFor(() => {
      expect(sent(SMS)).toHaveLength(1);
    });
    expect(await screen.findByText('Waiting to be sent')).toBeVisible();
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Send the text now' })).toBeNull();
    });
    expect(screen.queryByText(MORNING_WORDS.notConfigured.nothingByItself)).toBeNull();
    expect(sent(SMS)).toHaveLength(1);
  });
});

describe('the sender’s answer and a corrected number', () => {
  const notice = {
    id: 'e1e2e3e4-f1f2-4a1a-8b1b-c1c2c3c4c5c6',
    kind: 'REFUSAL_NOTICE',
    channels: ['PORTAL', 'SMS'],
    service_date: null,
    decided_at: '2026-12-18T10:00:00.000Z',
    current: true,
    deliveries: [
      { channel: 'PORTAL', outcome: 'IN_PORTAL', suppression_reason: null },
      { channel: 'SMS', outcome: 'ACCEPTED_BY_PROVIDER', suppression_reason: null },
    ],
    portal_access: 'AVAILABLE',
    next_action: 'WAIT',
    entry: { title: 'The recipient refused the parcel', text: 'Sender notice' },
  };
  const unapplied = {
    id: INSTRUCTION_ID,
    source: 'WHATSAPP',
    kind: 'CORRECTED_NUMBER',
    contact_number: '+233244555666',
    contact_name: null,
    note: null,
    recorded_at: '2026-12-19T08:00:00.000Z',
    from_name: 'Kofi (the shop)',
  };

  // Break caught: a notice told as arrived when it was only accepted, a retry offered that no operation has, or a sender's number applied without the officer's review.
  it('tells what each notice did on each channel and what to do next, with no resend', async () => {
    open(SENDER_KEYS, { [EXCEPTION]: () => json(200, exception({ notices: [notice] })) });
    await page();
    expect(await screen.findByText('The recipient refused the parcel')).toBeVisible();
    expect(screen.getByText('Portal: In the sender’s portal')).toBeVisible();
    expect(screen.getByText('Text: Sent; not known if it arrived')).toBeVisible();
    expect(screen.getByText('Wait: it is on its way.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /resend|send again|retry/i })).toBeNull();
  });

  // Break caught: a corrected number applied on a click, with the order's version not read, or a cancel that leaves the record changed.
  it('applies a corrected number only after review, with the order’s version, a key and a note; a cancel changes nothing', async () => {
    const { user } = open(APPLY_KEYS, {
      [EXCEPTION]: () => json(200, exception({ instructions: [unapplied] })),
      [ORDER]: () =>
        json(
          200,
          {
            id: ORDER_A,
            code: 'ACC-OR-7KQ2MZ',
            recipient: { name: 'Ama Mensah', phone: '+233240123567' },
          },
          etag('v7'),
        ),
      [CORRECT]: () => json(200, { id: ORDER_A, code: 'ACC-OR-7KQ2MZ' }),
    });
    await page();
    await user.click(await screen.findByRole('button', { name: 'Review and apply the number' }));
    let dialog = await screen.findByRole('alertdialog', { name: 'Apply the corrected number?' });
    expect(
      within(dialog).getByText(/The recipient is then called again on the new number/),
    ).toBeVisible();
    expect(within(dialog).getByText('+233244555666')).toBeVisible();
    // Cancelled: nothing was sent.
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(sent(CORRECT)).toHaveLength(0);
    expect(await screen.findByText('+233240123567')).toBeVisible();
    // Applied: the version read is the If-Match, the key is fresh, and the answer it came from is named.
    await user.click(screen.getByRole('button', { name: 'Review and apply the number' }));
    dialog = await screen.findByRole('alertdialog', { name: 'Apply the corrected number?' });
    await user.type(
      within(dialog).getByRole('textbox', { name: /Why the number is changed/ }),
      'The sender corrected it',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Apply the number' }));
    await waitFor(() => {
      expect(sent(CORRECT)).toHaveLength(1);
    });
    expect(sent(CORRECT)[0]?.headers.get('If-Match')).toBe('"v7"');
    expect(sent(CORRECT)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
    expect(await bodyOf(CORRECT)).toEqual({
      note: 'The sender corrected it',
      instruction_id: INSTRUCTION_ID,
      recipient: { phone: '+233244555666' },
    });
  });

  // Break caught: the apply offered to an officer who holds the calls' key alone, or the answer hidden from one who may not apply it.
  it('lets an officer with the calls’ key record the sender’s answer and tells them applying it is not theirs', async () => {
    const { user } = open(SENDER_KEYS, {
      [EXCEPTION]: () => json(200, exception()),
      [INSTRUCTION]: () => json(201, { instruction_id: INSTRUCTION_ID }),
    });
    await page();
    await user.click(await screen.findByRole('button', { name: 'Record the sender’s answer' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Record what the sender said?' });
    await user.selectOptions(within(dialog).getByLabelText(/How they answered/), 'WHATSAPP');
    await user.selectOptions(within(dialog).getByLabelText(/What they said/), 'CORRECTED_NUMBER');
    await user.type(within(dialog).getByLabelText(/Who gave the answer/), 'Kofi');
    await user.type(within(dialog).getByLabelText(/The number they gave/), '+233244555666');
    await user.click(within(dialog).getByRole('button', { name: 'Record the answer' }));
    await waitFor(() => {
      expect(sent(INSTRUCTION)).toHaveLength(1);
    });
    expect(await bodyOf(INSTRUCTION)).toEqual({
      source: 'WHATSAPP',
      kind: 'CORRECTED_NUMBER',
      from_name: 'Kofi',
      contact_number: '+233244555666',
    });
    expect(sent(INSTRUCTION)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
    expect(
      await screen.findByText(/Your account can’t apply a corrected number to an order/),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Review and apply the number' })).toBeNull();
    // Nothing was read of the order and nothing was applied.
    expect(sent(ORDER)).toHaveLength(0);
    expect(sent(CORRECT)).toHaveLength(0);
  });

  it('keeps the answer and the calls for an officer who may not read the sender’s notices', async () => {
    open(WORK_KEYS);
    await page();
    expect(
      await screen.findByText(/Your account can’t see what became of a sender’s notices/),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Record the sender’s answer' })).toBeVisible();
    expect(
      api.requests.some((request) => new URL(request.url).pathname.endsWith('/contact-exceptions')),
    ).toBe(false);
  });
});

describe('the other contacts and the senior decision', () => {
  const ADD = `POST /orders/${ORDER_A}/contacts`;
  const ESCALATE = `POST /orders/${ORDER_A}/confirmation/escalate`;

  // Break caught: a contact added in place of the recipient's own number, or sent with no key.
  it('adds another contact under a key and keeps the recipient’s own number as it is', async () => {
    const { user } = open(WORK_KEYS, {
      [ADD]: () =>
        json(201, {
          created: true,
          reconfirmed_only: false,
          contact: {
            id: INSTRUCTION_ID,
            purpose: 'DESIGNATED_RECEIVER',
            name: 'Esi Owusu',
            phone: '+233244000111',
            source: 'RECIPIENT',
            recorded_by_type: 'STAFF',
            recorded_at: '2026-12-19T08:00:00.000Z',
            state: 'ACTIVE',
            ended_at: null,
            reconfirmed_for_date: false,
          },
        }),
    });
    await page();
    await user.click(await screen.findByRole('button', { name: 'Add a contact' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Add a contact for this parcel?',
    });
    await user.click(within(dialog).getByRole('button', { name: 'Add the contact' }));
    expect(await within(dialog).findByText('Choose what this contact is for.')).toBeVisible();
    expect(sent(ADD)).toHaveLength(0);
    await user.selectOptions(
      within(dialog).getByLabelText(/What it is for/),
      'DESIGNATED_RECEIVER',
    );
    await user.selectOptions(within(dialog).getByLabelText(/Who gave it/), 'RECIPIENT');
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Esi Owusu');
    await user.type(within(dialog).getByRole('textbox', { name: /^Number/ }), '+233244000111');
    await user.click(within(dialog).getByRole('button', { name: 'Add the contact' }));
    await waitFor(() => {
      expect(sent(ADD)).toHaveLength(1);
    });
    expect(await bodyOf(ADD)).toEqual({
      purpose: 'DESIGNATED_RECEIVER',
      source: 'RECIPIENT',
      phone: '+233244000111',
      name: 'Esi Owusu',
    });
    expect(sent(ADD)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
    expect(screen.getByText('+233240123567')).toBeVisible();
  });

  it('sends a parcel for a senior decision with a reason and a note, under a key', async () => {
    const { user } = open(WORK_KEYS, {
      [ESCALATE]: () =>
        json(200, { order_id: ORDER_A, state: 'ESCALATED', reason_code: 'ADDRESS_UNRESOLVED' }),
    });
    await page();
    await user.click(await screen.findByRole('button', { name: 'Send for a senior decision' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Send this parcel for a senior decision?',
    });
    await user.click(within(dialog).getByRole('button', { name: 'Send for a decision' }));
    expect(await within(dialog).findByText('Choose a reason.')).toBeVisible();
    await user.selectOptions(within(dialog).getByLabelText(/Why/), 'ADDRESS_UNRESOLVED');
    await user.type(within(dialog).getByRole('textbox', { name: /Note/ }), 'No street name given');
    await user.click(within(dialog).getByRole('button', { name: 'Send for a decision' }));
    await waitFor(() => {
      expect(sent(ESCALATE)).toHaveLength(1);
    });
    expect(await bodyOf(ESCALATE)).toEqual({
      reason_code: 'ADDRESS_UNRESOLVED',
      note: 'No street name given',
    });
    expect(sent(ESCALATE)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
  });
});

describe('a refused parcel', () => {
  it('needs both words, each recorded on its own, and offers no new call', async () => {
    const { user } = open(
      WORK_KEYS,
      {
        [`POST /orders/${ORDER_A}/confirmation/reinstate`]: () =>
          json(200, {
            order_id: ORDER_A,
            reinstated: false,
            recipient_recorded: true,
            vendor_recorded: false,
          }),
      },
      { state: 'REFUSED' },
    );
    await page();
    expect(
      await screen.findByText(
        /Refused: it needs the recipient’s agreement and the sender’s confirmation/,
      ),
    ).toBeVisible();
    expect(screen.queryByRole('radio', { name: 'Confirmed' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Record the recipient’s agreement' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Record the recipient’s agreement?',
    });
    await user.type(
      within(dialog).getByRole('textbox', { name: /What the recipient said/ }),
      'Wants it after all',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Record the agreement' }));
    const route = `POST /orders/${ORDER_A}/confirmation/reinstate`;
    await waitFor(() => {
      expect(sent(route)).toHaveLength(1);
    });
    expect(await bodyOf(route)).toEqual({ party: 'RECIPIENT', note: 'Wants it after all' });
    expect(sent(route)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
    expect(await screen.findByText('Recorded. The other word is still needed.')).toBeVisible();
  });
});

const ATTEMPT_A = 'a1a2a3a4-b1b2-4c1c-8d1d-e1e2e3e4e5e1';
const ATTEMPT_B = 'a1a2a3a4-b1b2-4c1c-8d1d-e1e2e3e4e5e2';
const ATTEMPT_C = 'a1a2a3a4-b1b2-4c1c-8d1d-e1e2e3e4e5e3';
const reached = (more: Record<string, unknown>) =>
  attempt({ outcome: 'reschedule', reason_code: null, reason_label: null, ...more });

/**
 * **A call that reached the recipient and agreed nothing is told as that** (Batch 11, finding 01). The API records it as a reschedule that names no day, and the record gives each call's day or none: a reschedule
 * with no day is not "asked for another day", and it is never a missed call, a refusal or a charge. The words are drafts for the Product Owner (`CALL_WORDS`).
 */
describe('a call that reached the recipient and agreed nothing, as the record tells it', () => {
  const calls = () => within(screen.getByRole('list', { name: 'Calls to this recipient' }));

  // Break caught (finding 01): a reschedule that names no day told as one that asked for another day, or as a missed call, a refusal or a fee.
  it('is told in the calls so far as no arrangement agreed, and a reschedule that names a day as asking for it', async () => {
    open(
      WORK_KEYS,
      {},
      {
        state: 'DETAILS_CORRECTION_REQUIRED',
        confirmation_attempts: [
          reached({
            attempt_id: ATTEMPT_A,
            attempted_at: '2026-12-19T07:00:00.000Z',
            requested_date: '2026-12-21',
            note: 'Asked for Monday',
          }),
          reached({
            attempt_id: ATTEMPT_B,
            attempted_at: '2026-12-19T08:00:00.000Z',
            requested_date: null,
            note: 'Leaves the office at 2 pm',
          }),
        ],
      },
    );
    await page();
    const [newest, older] = calls().getAllByRole('listitem');
    expect(newest).toHaveTextContent(CALL_WORDS.noArrangement.history);
    expect(newest).toHaveTextContent(CALL_WORDS.noArrangement.historyDetail);
    expect(newest).toHaveTextContent(CALL_WORDS.noArrangement.historyHeld);
    expect(newest).toHaveTextContent('Leaves the office at 2 pm');
    expect(newest).not.toHaveTextContent('Asked for another day');
    expect(newest).not.toHaveTextContent(/asked for \d{4}/i);
    expect(newest?.textContent ?? '').not.toMatch(/missed|refus|fee|charge|penalt/i);
    // The one that named a day is told as before.
    expect(older).toHaveTextContent('Asked for another day');
    expect(older).toHaveTextContent('Asked for 2026-12-21.');
    expect(older).not.toHaveTextContent(CALL_WORDS.noArrangement.history);
  });

  // Break caught (finding 01): a call that agreed nothing but was about earlier details (kept as history, counting for nothing) told as one that left the parcel held, which it did not.
  it('does not say a call kept as history left the parcel held', async () => {
    open(
      WORK_KEYS,
      {},
      {
        state: 'AWAITING_ATTEMPT',
        confirmation_attempts: [
          reached({ attempt_id: ATTEMPT_A, requested_date: null, superseded: true }),
        ],
      },
    );
    await page();
    const [only] = calls().getAllByRole('listitem');
    expect(only).toHaveTextContent(CALL_WORDS.noArrangement.history);
    expect(only).toHaveTextContent(CALL_WORDS.noArrangement.historyDetail);
    expect(only).toHaveTextContent(
      'This call was about earlier details, so it counts for nothing now.',
    );
    expect(only).not.toHaveTextContent(CALL_WORDS.noArrangement.historyHeld);
  });

  // Break caught (finding 01): a held parcel still told that its details need correcting, under a call that has just said nothing needs correcting but a decision.
  it('says in the sentence of the record that the recipient was reached and the parcel is held for the office', async () => {
    open(
      WORK_KEYS,
      {},
      {
        state: 'DETAILS_CORRECTION_REQUIRED',
        confirmation_attempts: [reached({ attempt_id: ATTEMPT_A, requested_date: null })],
      },
    );
    await page();
    expect(
      await screen.findByText(`Ama Mensah. ${CALL_WORDS.noArrangement.sentence}`),
    ).toBeVisible();
  });

  // Break caught (finding 01): the sentence given to every held parcel, so that a place or a day asked for is told as no arrangement; or one given to a call that counts for nothing.
  it('keeps the sentence of a held parcel for a hold that came of anything else, and of a call kept as history', async () => {
    open(
      WORK_KEYS,
      {},
      {
        state: 'DETAILS_CORRECTION_REQUIRED',
        confirmation_attempts: [
          reached({
            attempt_id: ATTEMPT_A,
            attempted_at: '2026-12-19T07:00:00.000Z',
            requested_date: null,
          }),
          attempt({
            attempt_id: ATTEMPT_B,
            attempted_at: '2026-12-19T08:00:00.000Z',
            outcome: 'address_correction',
            reason_code: null,
            reason_label: null,
          }),
          reached({
            attempt_id: ATTEMPT_C,
            attempted_at: '2026-12-19T09:00:00.000Z',
            requested_date: null,
            superseded: true,
          }),
        ],
      },
    );
    await page();
    // The last call that counts is the address, and the one after it was about earlier details.
    expect(
      await screen.findByText('Ama Mensah. The details need correcting before the next call.'),
    ).toBeVisible();
    expect(screen.queryByText(`Ama Mensah. ${CALL_WORDS.noArrangement.sentence}`)).toBeNull();
  });

  // Break caught (finding 01): "held for the office" said of a parcel that is no longer held (the office decided it since), because the call in its history agreed nothing.
  it('says it only while the parcel is held: a parcel the office has since confirmed is told as confirmed', async () => {
    open(
      WORK_KEYS,
      {},
      {
        state: 'CONFIRMED',
        confirmation_attempts: [reached({ attempt_id: ATTEMPT_A, requested_date: null })],
      },
    );
    await page();
    expect(await screen.findByText('Ama Mensah. Confirmed.')).toBeVisible();
    expect(screen.queryByText(`Ama Mensah. ${CALL_WORDS.noArrangement.sentence}`)).toBeNull();
  });
});

/**
 * **Who answered a call that agreed nothing, as the next officer reads it** (contract 5.210.0; the independent review of PR #158, finding 3). The call is held for arrangement as it always was; the member that says which
 * receiver answered (`answered_by`) is the REAL one, captured by `call-answered-by.db.test.ts` and set on the builder's held record (a SYNTHETIC record, a REAL member). **A call that recorded nobody is not the
 * recipient's**, and what a receiver said is never told as an agreement.
 */
describe('a call a receiver answered, as the record tells it', () => {
  const REAL = (
    JSON.parse(
      readFileSync(
        resolve(
          import.meta.dirname,
          '../../../../../test/fixtures/confirmation/record-call-answered-by.json',
        ),
        'utf8',
      ),
    ) as { confirmation_attempts: { answered_by: { receiver_contact_id: string } }[] }
  ).confirmation_attempts[0]?.answered_by;
  const KOFI = REAL?.receiver_contact_id ?? '';
  const receiver = (more: Record<string, unknown> = {}) => ({
    id: KOFI,
    purpose: 'DESIGNATED_RECEIVER',
    name: 'Kofi Owusu',
    phone: '+233245550613',
    source: 'RECIPIENT',
    recorded_at: '2026-12-18T09:00:00.000Z',
    state: 'ACTIVE',
    reconfirmed_for_date: false,
    ...more,
  });
  const none = (more: Record<string, unknown> = {}) =>
    attempt({
      outcome: 'reschedule',
      reason_code: null,
      reason_label: null,
      requested_date: null,
      ...more,
    });
  const held = (calls: Record<string, unknown>[]) => ({
    state: 'DETAILS_CORRECTION_REQUIRED',
    held_for_arrangement: true,
    confirmation_attempts: calls,
  });
  const calls = () => within(screen.getByRole('list', { name: 'Calls to this recipient' }));

  it('tells which receiver answered, that nothing was agreed, and keeps the hold as it was', async () => {
    open(
      WORK_KEYS,
      { [CONTACTS]: () => contactsList([receiver()]) },
      held([none({ answered_by: { receiver_contact_id: KOFI } })]),
    );
    await page();
    const [only] = calls().getAllByRole('listitem');
    expect(only).toHaveTextContent(
      'A receiver the recipient named (Kofi Owusu) answered. Nothing was agreed, so nothing is agreed in the recipient’s name.',
    );
    // It is told with the call that agreed nothing, and the hold's own sentence is as it was.
    expect(only).toHaveTextContent(CALL_WORDS.noArrangement.history);
    expect(screen.getByText(`Ama Mensah. ${CALL_WORDS.noArrangement.sentence}`)).toBeVisible();
    // No day is said to be asked for, and nothing says it was accepted or agreed.
    expect(only).not.toHaveTextContent(/Asked for|agreed to|accepted/i);
  });

  it('says nothing of who answered a call that recorded nobody, and never the recipient', async () => {
    open(WORK_KEYS, { [CONTACTS]: () => contactsList([receiver()]) }, held([none()]));
    await page();
    const [only] = calls().getAllByRole('listitem');
    expect(only).not.toHaveTextContent(/answered\./);
    expect(only).not.toHaveTextContent(/The recipient answered/i);
  });
});

/**
 * **A day a receiver asked for, as the next officer reads it** (Batch 14's repairs, D2; contract 5.204.0). The call is kept as the receiver's and the parcel is held for the office, so the record has to say, with no
 * query of the database: who asked for the day, which day, and the promise that still stands. The member that says who (`agreed_by`, `receiver_contact_id`) is the REAL one of `record-receiver-day`, captured from the API by
 * `receiver-redirect.db.test.ts`, set on the builder's held record (a SYNTHETIC record, a REAL member). **What a call did not record is not the recipient's**, and a day is told as asked and never as accepted or moved.
 */
describe('a day a receiver asked for, as the record tells it', () => {
  const [REAL_CALL = {}] = (
    JSON.parse(
      readFileSync(
        resolve(
          import.meta.dirname,
          '../../../../../test/fixtures/confirmation/record-receiver-day.json',
        ),
        'utf8',
      ),
    ) as { confirmation_attempts: Record<string, unknown>[] }
  ).confirmation_attempts;
  const KOFI = REAL_CALL.receiver_contact_id as string;
  const receiver = (more: Record<string, unknown> = {}) => ({
    id: KOFI,
    purpose: 'DESIGNATED_RECEIVER',
    name: 'Kofi Owusu',
    phone: '+233245550613',
    source: 'RECIPIENT',
    recorded_at: '2026-12-18T09:00:00.000Z',
    state: 'ACTIVE',
    reconfirmed_for_date: false,
    ...more,
  });
  const asked = (more: Record<string, unknown> = {}) =>
    attempt({
      outcome: 'reschedule',
      reason_code: null,
      reason_label: null,
      requested_date: '2026-12-23',
      agreed_by: REAL_CALL.agreed_by,
      receiver_contact_id: KOFI,
      ...more,
    });
  const held = (calls: Record<string, unknown>[], more: Record<string, unknown> = {}) => ({
    state: 'DETAILS_CORRECTION_REQUIRED',
    confirmation_attempts: calls,
    card: fullCard({ committed_date: '2026-12-19' }),
    ...more,
  });
  const calls = () => within(screen.getByRole('list', { name: 'Calls to this recipient' }));
  const W = CALL_WORDS.receiverDay;

  // Break caught (D2): a day a receiver asked for read as "Asked for 2026-12-23" with nobody named, so that the next officer took it for the recipient's own and nothing said which promise stood.
  it('tells who asked for the day, which day and the promise that stands, and that nothing was moved', async () => {
    open(WORK_KEYS, { [CONTACTS]: () => contactsList([receiver()]) }, held([asked()]));
    await page();
    expect(await screen.findByText(W.title)).toBeVisible();
    expect(
      screen.getByText('A receiver the recipient named (Kofi Owusu) asked for Wed 23 Dec 2026.'),
    ).toBeVisible();
    expect(
      screen.getByText(
        'The ordinary rule does not accept this day (or it changes the price), so nothing was moved: the parcel is still promised for Sat 19 Dec 2026. The office decides the day.',
      ),
    ).toBeVisible();
    // The call is told in the calls so far with the same who, beside the day it asked for.
    const [only] = calls().getAllByRole('listitem');
    expect(only).toHaveTextContent('Asked for 2026-12-23.');
    expect(only).toHaveTextContent('A receiver the recipient named (Kofi Owusu) asked for it.');
    // It is a request that waits: the page never says it was accepted, applied or moved to the new day.
    expect(screen.queryByText(/accepted|applied|promised for Wed 23/i)).toBeNull();
  });

  it('says a receiver asked for the day without a name where the contacts do not name it, and still names an ended one', async () => {
    open(WORK_KEYS, { [CONTACTS]: () => contactsList([]) }, held([asked()]));
    await page();
    expect(
      await screen.findByText('A receiver the recipient named asked for Wed 23 Dec 2026.'),
    ).toBeVisible();
    expect(calls().getAllByRole('listitem')[0]).toHaveTextContent(
      'A receiver the recipient named asked for it.',
    );
  });

  it('names a receiver who has since been ended, because the call was theirs', async () => {
    open(
      WORK_KEYS,
      { [CONTACTS]: () => contactsList([receiver({ state: 'ENDED' })]) },
      held([asked()]),
    );
    await page();
    expect(
      await screen.findByText(
        'A receiver the recipient named (Kofi Owusu) asked for Wed 23 Dec 2026.',
      ),
    ).toBeVisible();
  });

  // Unknown history stays unknown: a call that recorded nobody is not told as the recipient's, and the recipient's own call is told as theirs.
  it('tells a call that recorded nobody as not recorded, and a call of the recipient as the recipient’s, and draws no notice for either', async () => {
    open(
      WORK_KEYS,
      {},
      held([
        asked({ attempt_id: ATTEMPT_A, agreed_by: null, receiver_contact_id: null }),
        asked({
          attempt_id: ATTEMPT_B,
          attempted_at: '2026-12-19T09:00:00.000Z',
          agreed_by: 'RECIPIENT',
          receiver_contact_id: null,
        }),
      ]),
    );
    await page();
    const [newest, older] = calls().getAllByRole('listitem');
    expect(newest).toHaveTextContent(CALL_WORDS.history.askedByRecipient);
    expect(older).toHaveTextContent(CALL_WORDS.history.askedByNobodyRecorded);
    expect(older).not.toHaveTextContent(/the recipient asked/i);
    expect(screen.queryByText(W.title)).toBeNull();
  });

  it.each([
    ['a call kept as history', held([asked({ superseded: true })])],
    ['a parcel that is not held for the office', held([asked()], { state: 'AWAITING_ATTEMPT' })],
    [
      'a later call that stands',
      held([
        asked(),
        attempt({
          attempt_id: ATTEMPT_B,
          attempted_at: '2026-12-19T09:00:00.000Z',
          outcome: 'reschedule',
          reason_code: null,
          reason_label: null,
          requested_date: null,
        }),
      ]),
    ],
  ])('draws no notice for %s', async (_name, state) => {
    open(WORK_KEYS, { [CONTACTS]: () => contactsList([receiver()]) }, state);
    await page();
    expect(screen.queryByText(W.title)).toBeNull();
  });
});
