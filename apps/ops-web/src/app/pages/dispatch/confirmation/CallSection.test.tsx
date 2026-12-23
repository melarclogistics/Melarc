import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { CALL_WORDS } from '../../../../platform/problem/dispatch-copy';
import { CALL_FORM_WORDS, SPEAKER_PROBLEM_WORDS } from './call-form-model';
import {
  ORDER_A,
  SENDER_KEYS,
  VERSION_A,
  VERSION_B,
  WORK_KEYS,
  attempt,
  confirmationApi,
  contactsList,
  exception,
  fullCard,
  location,
  reasonsAnswer,
  record,
  recordHeldForArrangement,
  recordHeldForOps,
} from '../../../../test-support/confirmation-fixture';
import {
  installFakeApi,
  json,
  type FakeApi,
  type Handler,
} from '../../../../test-support/fake-api';
import { renderApp } from '../../../../test-support/render-app';
import { refusal } from '../../../../test-support/staff-api';

/**
 * The call form of a parcel (SLICE-002, Batch 10: B9-01 and B9-02). **What the form sends is what the officer said the recipient said, about the details the call began about**, and what the
 * server answers is what the page then draws: a change of place settled on the call goes in one body with the agreement that settles it, a confirmed call has no place to change, a call that did not
 * get through carries nothing of the others, and a draft is bound to the version of the details it began about, never relabelled with a newer one.
 */
const RECORD = `GET /orders/${ORDER_A}/confirmation`;
const CONTACTS = `GET /orders/${ORDER_A}/contacts`;
const EXCEPTION = `GET /orders/${ORDER_A}/contact-exceptions`;
const REASONS = 'GET /reason-definitions';
const ATTEMPT = `POST /orders/${ORDER_A}/confirmation/attempts`;
const CLAIM = `POST /orders/${ORDER_A}/confirmation/claim`;
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NUMBER_A = '+233240123567';
const NUMBER_B = '+233244999888';
const EARLIER = 'Record what I typed as a call about the earlier details';
const NEW_CALL = 'Start a new call about the details as they are now';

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

/** The record as it is once the recipient's number is another one, and its version with it. */
const movedRecord = (more: Record<string, unknown> = {}) =>
  record({
    contact_version: VERSION_B,
    card: fullCard({ recipient_phone: NUMBER_B }),
    ...more,
  });

const sent = (route: string) =>
  api.requests.filter(
    (request) =>
      `${request.method} ${new URL(request.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );
const bodyOf = async (route = ATTEMPT, index = -1): Promise<Record<string, unknown>> =>
  (await sent(route).at(index)?.clone().json()) as Record<string, unknown>;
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
type User = ReturnType<typeof open>['user'];
const choose = (user: User, outcome: string) =>
  user.click(screen.getByRole('radio', { name: outcome }));
const recordTheCall = (user: User) =>
  user.click(screen.getByRole('button', { name: 'Record the call' }));
const addressField = () => screen.getByRole('textbox', { name: /The address they gave/ });
const landmarkField = () => screen.getByRole('textbox', { name: 'A landmark' });
const receiverName = () =>
  screen.getByRole('textbox', { name: /A receiver named on the call: name/ });
const receiverNumber = () =>
  screen.getByRole('textbox', { name: /A receiver named on the call: number/ });
const amountField = () => screen.getByRole('textbox', { name: /amount the recipient was told/i });
const noteField = () => screen.getByRole('textbox', { name: /^Note/ });
const routeTick = () =>
  screen.queryByRole('checkbox', { name: /can be reached on the day’s route/ });
const tickRoute = (user: User) => {
  const tick = routeTick();
  if (tick === null) throw new Error('The route tick is not on the form.');
  return user.click(tick);
};
/** Types the amount the recipient was told and says what the recipient said to it: a quote is not a consent, so a figure is sent as agreed only with the officer's "yes". */
async function typeAmount(
  user: User,
  amount: string,
  answer = 'Yes, they agreed to pay it',
): Promise<void> {
  await user.type(amountField(), amount);
  await user.click(screen.getByRole('radio', { name: answer }));
}
/** Types a day into the date field: the digits of day, month and year, which the field puts its slashes into. */
async function typeDay(user: User, digits: string): Promise<void> {
  const group = screen.getByRole('group', { name: /The day they asked for/ });
  await user.click(within(group).getByRole('textbox'));
  await user.keyboard(digits);
}

describe('a change of place the recipient settled on the call', () => {
  // Break caught (B9-01): a workable change of place with GHS 35 told sent as the corrected address alone, so that a conversation that settled it is held for the office as a request that settled nothing.
  it('is one body: the address, its landmark and the agreement, with the amount told in whole pesewas and no day or time', async () => {
    const { user } = open(WORK_KEYS, {
      [ATTEMPT]: () => json(201, record({ state: 'CONFIRMED' })),
    });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.type(landmarkField(), 'Next to the bank');
    await typeAmount(user, '35.00');
    await tickRoute(user);
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    const body = await bodyOf();
    expect(body).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Office Tower, fourth floor', landmark: 'Next to the bank' },
      agreement: { agreed_by: 'RECIPIENT', route_workable: true, amount_due_minor: 3500 },
    });
    expect(Object.keys(body)).not.toContain('requested_date');
    expect(JSON.stringify(body)).not.toMatch(/window|time|slot/);
    expect(sent(ATTEMPT)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
  });

  // Break caught (B9-01): consent inferred from an address, so that a place the recipient only named is sent as one the recipient agreed to.
  it('sends no agreement at all when only an address was given', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    const body = await bodyOf();
    expect(body).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Office Tower, fourth floor' },
    });
    expect(Object.keys(body)).not.toContain('agreement');
  });

  // Break caught (B9-01): a receiver the recipient named on the call put in place of the recipient's number, or left out of the call that settled the place.
  it('names a receiver given on the call as the receiver of the agreement, and sends nothing as the recipient’s own number', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.type(receiverName(), 'Esi Owusu');
    await user.type(receiverNumber(), '024 400 0111');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Office Tower, fourth floor' },
      agreement: { agreed_by: 'RECIPIENT', receiver: { name: 'Esi Owusu', phone: '024 400 0111' } },
    });
  });

  // Break caught (B9-01): half of a receiver sent (a name with no number), which the server would refuse after the officer had left the call.
  it('refuses a receiver with a name and no number, and an amount that is not a figure, before anything is sent', async () => {
    const { user } = open(WORK_KEYS);
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.type(receiverName(), 'Esi Owusu');
    await user.type(amountField(), '3 5');
    await recordTheCall(user);
    expect(await screen.findByText('Enter the receiver’s number.')).toBeVisible();
    expect(screen.getByText('Enter the amount as a figure, for example 35.50.')).toBeVisible();
    expect(sent(ATTEMPT)).toHaveLength(0);
  });

  // Break caught (B9-01): a new day with a new place sent without what was agreed for the place, so that the day moves and the place waits as a request.
  it('sends a new day with a new place, and the agreement about that place, together', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Asked for another day');
    await typeDay(user, '21122026');
    await user.type(
      screen.getByRole('textbox', { name: /The new place, if they gave one/ }),
      'Office Tower, fourth floor',
    );
    await tickRoute(user);
    await typeAmount(user, '35');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'reschedule',
      requested_date: '2026-12-21',
      corrected_address: { address: 'Office Tower, fourth floor' },
      agreement: { agreed_by: 'RECIPIENT', route_workable: true, amount_due_minor: 3500 },
    });
  });

  // Batch 14, item 07: the API leg of the journey of a day that changes the price (E6.3c) sends the body the real call form builds, held here: a day alone, and the recipient's agreement to the exact amount
  // (the amount she was told for that day, and said yes to), with no place, no route, no receiver and no time.
  it('sends a day and the recipient’s agreement to an amount exactly as the journey of a day that changes the price does', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Asked for another day');
    await typeDay(user, '21122026');
    await typeAmount(user, '80');
    await user.click(screen.getByRole('radio', { name: 'Yes, they agreed to pay it' }));
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'reschedule',
      requested_date: '2026-12-21',
      agreement: { agreed_by: 'RECIPIENT', amount_due_minor: 8000 },
    });
  });

  // Break caught (B9-01): a route tick offered, and sent, for a day with no place; or a place typed and cleared still sending its agreement.
  it('offers the route tick only with a place, and sends a day alone with no address and no place agreement', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Asked for another day');
    await typeDay(user, '21122026');
    expect(routeTick()).toBeNull();
    const place = screen.getByRole('textbox', { name: /The new place, if they gave one/ });
    await user.type(place, 'Office Tower');
    await tickRoute(user);
    expect(routeTick()).toBeChecked();
    // The place is taken out again: the tick goes with it, whatever it still holds.
    await user.clear(place);
    expect(routeTick()).toBeNull();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'reschedule',
      requested_date: '2026-12-21',
    });
  });

  // Break caught (B9-01): a day alone that still sends the receiver or the amount typed with it as a place's agreement; the API takes them, but never that the route reaches a place.
  it('may send a receiver and the amount told with a day alone', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Asked for another day');
    await typeDay(user, '21122026');
    await user.type(receiverName(), 'Esi Owusu');
    await user.type(receiverNumber(), '0244000111');
    await typeAmount(user, '35');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'reschedule',
      requested_date: '2026-12-21',
      agreement: {
        agreed_by: 'RECIPIENT',
        receiver: { name: 'Esi Owusu', phone: '0244000111' },
        amount_due_minor: 3500,
      },
    });
  });
});

describe('what a call that is not about a place leaves out', () => {
  // Break caught (B9-01): a confirmed call that offers to say the route reaches a changed place, which a confirmed call does not have; and a confirmed call that does not say where to go instead.
  it('is a confirmed call with no route tick, which says that a different place is another outcome', async () => {
    const { user } = open(WORK_KEYS);
    await page();
    await choose(user, 'Confirmed');
    expect(routeTick()).toBeNull();
    expect(
      screen.getByText(
        /If the recipient gave a different place, choose “Gave another address” instead/,
      ),
    ).toBeVisible();
    // The place it may be left, a receiver and the amount told are still the confirmed call's.
    expect(screen.getByRole('textbox', { name: /Where it may be left/ })).toBeVisible();
    expect(receiverName()).toBeVisible();
    expect(amountField()).toBeVisible();
  });

  // Break caught (B9-01): an address typed under "Gave another address" and left when the officer changed their mind, sent as a place with a call that confirmed the parcel where it was.
  it('sends no corrected address, no route tick and no agreement of another outcome with a confirmed call', async () => {
    const { user } = open(WORK_KEYS, {
      [ATTEMPT]: () => json(201, record({ state: 'CONFIRMED' })),
    });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.type(landmarkField(), 'Next to the bank');
    await tickRoute(user);
    await choose(user, 'Confirmed');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    const body = await bodyOf();
    expect(body).toEqual({ contact_version: VERSION_A, outcome: 'confirmed' });
    expect(Object.keys(body)).not.toContain('corrected_address');
  });

  // Break caught (B9-01): the receiver and the amount of a confirmed call lost, or the route tick of an address correction carried into it.
  it('sends the place it may be left, the receiver and the amount told with a confirmed call, and never that the route reaches a place', async () => {
    const { user } = open(WORK_KEYS, {
      [ATTEMPT]: () => json(201, record({ state: 'CONFIRMED' })),
    });
    await page();
    // A tick left on under another outcome is not carried across.
    await choose(user, 'Gave another address');
    await tickRoute(user);
    await choose(user, 'Confirmed');
    await user.type(
      screen.getByRole('textbox', { name: /Where it may be left/ }),
      'Reception of the office',
    );
    await user.type(receiverName(), 'Esi Owusu');
    await user.type(receiverNumber(), '0244000111');
    await typeAmount(user, '35.5');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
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

  // Break caught (B9-01): a call that did not get through carrying an agreement typed under another outcome, so that "no answer" is recorded with a receiver and an amount nobody confirmed.
  it('sends a call that did not get through with its reason alone, whatever was typed under another outcome', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Confirmed');
    await user.type(receiverName(), 'Esi Owusu');
    await user.type(receiverNumber(), '0244000111');
    await typeAmount(user, '35');
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await tickRoute(user);
    await choose(user, 'Not reached');
    await user.selectOptions(
      await screen.findByLabelText(/Why it did not get through/),
      'NO_ANSWER',
    );
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'unreachable',
      reason_code: 'NO_ANSWER',
    });
  });
});

describe('what the page draws once a call is recorded', () => {
  const change = async (user: User) => {
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await tickRoute(user);
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
  };

  // Break caught (B9-01): a page that says the parcel is confirmed because the officer sent an agreement, when only the server's answer says so.
  it('shows the parcel confirmed when the server answers it confirmed', async () => {
    const { user } = open(WORK_KEYS, {
      [ATTEMPT]: () => json(201, record({ state: 'CONFIRMED' })),
    });
    await change(user);
    expect(await screen.findByText('Ama Mensah. Confirmed.')).toBeVisible();
    expect(screen.queryByText(/The details need correcting/)).toBeNull();
  });

  // Break caught (B9-01): a place that was agreed on the call drawn as settled when the server kept it for the office: the server decides whether an agreement settles a change.
  it('shows the parcel still held when the server answers it still held, whatever was agreed', async () => {
    const { user } = open(WORK_KEYS, {
      [ATTEMPT]: () => json(201, record({ state: 'DETAILS_CORRECTION_REQUIRED' })),
    });
    await change(user);
    expect(
      await screen.findByText('Ama Mensah. The details need correcting before the next call.'),
    ).toBeVisible();
    expect(screen.queryByText('Ama Mensah. Confirmed.')).toBeNull();
    expect(await screen.findByText(/The call is recorded/)).toBeVisible();
  });
});

describe('a draft is bound to the details it began about', () => {
  /** A record that is read as A until the test moves it to B: the number, and the version with it. */
  function moving() {
    let now: 'A' | 'B' = 'A';
    return {
      handler: () => json(200, now === 'A' ? record() : movedRecord()),
      toB: () => {
        now = 'B';
      },
    };
  }

  // Break caught (B9-02): an answer about number A sent as an answer about number B because the record was read again while the officer was typing.
  it('shows what changed, then and now, and records the draft as a call about the earlier details, under the version it began about', async () => {
    const world = moving();
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.handler,
      [ATTEMPT]: () => refusal(409, 'STATE_CONFLICT', { rule: 'contact_superseded' }),
    });
    await page();
    await choose(user, 'Confirmed');
    await user.type(noteField(), 'The recipient confirmed by voice');
    world.toB();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    // The warning says what the number was and is, and that the typing is about the earlier one.
    expect(
      await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`),
    ).toBeVisible();
    expect(screen.getByText(/What you typed is about the earlier details/)).toBeVisible();
    expect(noteField()).toHaveValue('The recipient confirmed by voice');
    // The plain button of the call is no way to send it: only the two acts of the warning are.
    expect(screen.queryByRole('button', { name: 'Record the call' })).toBeNull();
    expect(sent(ATTEMPT)).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: EARLIER }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'confirmed',
      note: 'The recipient confirmed by voice',
    });
    expect(sent(ATTEMPT)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
  });

  // Break caught (B9-02): a draft quietly bound to the new details by the next thing typed into it, so that the warning goes and the call is sent under a version it was not about.
  it('stays about the earlier details when more is typed into it after the warning', async () => {
    const world = moving();
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.handler,
      [ATTEMPT]: () => refusal(409, 'STATE_CONFLICT', { rule: 'contact_superseded' }),
    });
    await page();
    await choose(user, 'Confirmed');
    await user.type(noteField(), 'First');
    world.toB();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`);
    await user.type(noteField(), ' and more');
    expect(screen.getByText(/The details changed after you began this call/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: EARLIER }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'confirmed',
      note: 'First and more',
    });
  });

  // Break caught (B9-02): a draft carried to the new details by a "new call" that kept what was typed, or a new call that still names the old version.
  it('starts a new call about the details as they are now: nothing typed is carried, and the call names the new version', async () => {
    const world = moving();
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.handler,
      [ATTEMPT]: () => json(201, movedRecord({ state: 'CONFIRMED' })),
    });
    await page();
    await choose(user, 'Confirmed');
    await user.type(noteField(), 'The recipient confirmed by voice');
    world.toB();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await user.click(await screen.findByRole('button', { name: NEW_CALL }));
    // The form is empty, the warning is gone, and nothing was sent.
    expect(screen.getAllByRole('radio').some((each) => (each as HTMLInputElement).checked)).toBe(
      false,
    );
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    expect(screen.queryByRole('textbox', { name: /^Note/ })).toBeNull();
    expect(sent(ATTEMPT)).toHaveLength(0);
    // The button that held the focus went with the warning: the focus is on the first thing to answer, not lost to the page.
    expect(screen.getAllByRole('radio')[0]).toHaveFocus();
    await choose(user, 'Confirmed');
    expect(noteField()).toHaveValue('');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({ contact_version: VERSION_B, outcome: 'confirmed' });
  });

  // Break caught (B9-02): a draft the server has kept as history left in the form, to be sent again as a new call about details it was not about.
  it('is cleared when the server kept it as history, and the explanation stays until the record is read again', async () => {
    const world = moving();
    let calls = 0;
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.handler,
      [ATTEMPT]: () => {
        calls += 1;
        return calls === 1
          ? refusal(409, 'STATE_CONFLICT', { rule: 'contact_superseded' })
          : json(201, movedRecord({ state: 'CONFIRMED' }));
      },
    });
    await page();
    await choose(user, 'Confirmed');
    await user.type(noteField(), 'The recipient confirmed by voice');
    world.toB();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await user.click(await screen.findByRole('button', { name: EARLIER }));
    await alertSaying(/The details changed while you were calling. This call was kept as history/);
    // Nothing of the draft is left, and the warning that offered the acts is gone with it.
    expect(screen.getAllByRole('radio').some((each) => (each as HTMLInputElement).checked)).toBe(
      false,
    );
    expect(screen.queryByRole('textbox', { name: /^Note/ })).toBeNull();
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    expect(screen.queryByRole('button', { name: EARLIER })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record the call' })).toBeNull();
    // The page is not what the server has: no call is begun on it until it is read again.
    expect(screen.getByRole('radio', { name: 'Confirmed' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Read the record again' }));
    // A call begun now, once the record is read, is about the details as they are now.
    await waitFor(() => {
      expect(screen.getByText(NUMBER_B)).toBeVisible();
    });
    expect(screen.getByRole('radio', { name: 'Confirmed' })).toBeEnabled();
    await choose(user, 'Confirmed');
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(2);
    });
    expect(await bodyOf(ATTEMPT, 1)).toEqual({ contact_version: VERSION_B, outcome: 'confirmed' });
  });

  // Break caught (B9-02): any refusal clearing what the officer typed, so that a note refused for its words, or a call that someone else is making, costs them the call they wrote.
  it('keeps the draft as it is when the server refuses it for any other reason', async () => {
    const { user } = open(WORK_KEYS, {
      [ATTEMPT]: () => refusal(409, 'STATE_CONFLICT', { rule: 'claimed' }),
    });
    await page();
    await choose(user, 'Confirmed');
    await user.type(noteField(), 'The recipient confirmed by voice');
    await recordTheCall(user);
    await alertSaying(/The details changed while you were calling. Check them and call again/);
    expect(noteField()).toHaveValue('The recipient confirmed by voice');
    expect(screen.getByRole('radio', { name: 'Confirmed' })).toBeChecked();
  });

  // Break caught (B9-02): a lost answer sent again as a new call about the details now on the record, so that the retry is a different call under the same key, or a second call.
  it('sends a call whose answer was lost again with the same body and the same key, although the record was read again meanwhile', async () => {
    const world = moving();
    let calls = 0;
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.handler,
      [ATTEMPT]: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(json(201, movedRecord({ state: 'CONFIRMED' })));
      },
    });
    await page();
    await choose(user, 'Confirmed');
    await user.type(noteField(), 'The recipient confirmed by voice');
    await recordTheCall(user);
    await alertSaying(/We could not confirm whether this was done/);
    world.toB();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`);
    // While the answer is in doubt the form is held as it was sent, and neither act of the warning is offered.
    expect(screen.queryByRole('button', { name: NEW_CALL })).toBeNull();
    expect(screen.queryByRole('button', { name: EARLIER })).toBeNull();
    expect(noteField()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(2);
    });
    expect(await bodyOf(ATTEMPT, 1)).toEqual(await bodyOf(ATTEMPT, 0));
    expect((await bodyOf(ATTEMPT, 1)).contact_version).toBe(VERSION_A);
    expect(sent(ATTEMPT)[1]?.headers.get('Idempotency-Key')).toBe(
      sent(ATTEMPT)[0]?.headers.get('Idempotency-Key'),
    );
  });

  // Break caught (B9-02): a lost answer whose retry is answered "kept as history" (the command stays in doubt, so no refusal is told as it arrives) leaving the draft in the form and "Try again" on offer,
  // so that the same call can be recorded as history a second time.
  it('is consumed when the retry of a lost answer is answered that the call was kept as history, and nothing sends it again', async () => {
    const world = moving();
    let calls = 0;
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.handler,
      [ATTEMPT]: () => {
        calls += 1;
        if (calls === 1) return Promise.reject(new TypeError('Failed to fetch'));
        return Promise.resolve(
          calls === 2
            ? refusal(409, 'STATE_CONFLICT', { rule: 'contact_superseded' })
            : json(201, movedRecord({ state: 'CONFIRMED' })),
        );
      },
    });
    await page();
    await choose(user, 'Confirmed');
    await user.type(noteField(), 'The recipient confirmed by voice');
    await recordTheCall(user);
    await alertSaying(/We could not confirm whether this was done/);
    world.toB();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await alertSaying(/The details changed while you were calling. This call was kept as history/);
    // The server has the call as history: the draft is gone, and so are the warning and every way to send it.
    expect(screen.getAllByRole('radio').some((each) => (each as HTMLInputElement).checked)).toBe(
      false,
    );
    expect(screen.queryByRole('textbox', { name: /^Note/ })).toBeNull();
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    expect(screen.queryByRole('button', { name: EARLIER })).toBeNull();
    expect(screen.queryByRole('button', { name: NEW_CALL })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record the call' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    // The alert does not say it can be tried again, and the form is still held while the answer is in doubt.
    expect(
      screen
        .getAllByRole('alert')
        .map((each) => each.textContent)
        .join(' '),
    ).not.toMatch(/You can try again/);
    expect(screen.getByRole('radio', { name: 'Confirmed' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Check the record' })).toBeVisible();
    // Two sends of the one command, under one key and one body: nothing more went.
    expect(sent(ATTEMPT)).toHaveLength(2);
    expect(sent(ATTEMPT)[1]?.headers.get('Idempotency-Key')).toBe(
      sent(ATTEMPT)[0]?.headers.get('Idempotency-Key'),
    );
    expect(await bodyOf(ATTEMPT, 1)).toEqual(await bodyOf(ATTEMPT, 0));
    // Looking at the record leaves a clean form bound to nothing.
    await user.click(screen.getByRole('button', { name: 'Check the record' }));
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Confirmed' })).toBeEnabled();
    });
    expect(screen.getAllByRole('radio').some((each) => (each as HTMLInputElement).checked)).toBe(
      false,
    );
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    expect(screen.queryByRole('button', { name: EARLIER })).toBeNull();
    expect(sent(ATTEMPT)).toHaveLength(2);
    // A call begun now is a new one, about the details as they are now, under a key of its own.
    await choose(user, 'Confirmed');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(3);
    });
    expect(await bodyOf(ATTEMPT, 2)).toEqual({ contact_version: VERSION_B, outcome: 'confirmed' });
    expect(sent(ATTEMPT)[2]?.headers.get('Idempotency-Key')).not.toBe(
      sent(ATTEMPT)[0]?.headers.get('Idempotency-Key'),
    );
  });

  // Break caught (B9-02): a warning that cries wolf when the record is read again and nothing moved, or a re-read that clears what the officer typed.
  it('says nothing and keeps the form untouched when the record is read again at the same version', async () => {
    const { user } = open(WORK_KEYS);
    await page();
    await choose(user, 'Confirmed');
    await user.type(noteField(), 'The recipient confirmed by voice');
    const reads = sent(RECORD).length;
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => {
      expect(sent(RECORD).length).toBeGreaterThan(reads);
    });
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Record the call' })).toBeVisible();
    expect(noteField()).toHaveValue('The recipient confirmed by voice');
    expect(screen.getByRole('radio', { name: 'Confirmed' })).toBeChecked();
  });

  // Break caught (B9-02): a draft bound to the version of the page when it opened, so that a call begun after a re-read is called stale before it was typed.
  it('takes the version of the first change, so that a call begun after a re-read is about the new details', async () => {
    const world = moving();
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.handler,
      [ATTEMPT]: () => json(201, movedRecord({ state: 'CONFIRMED' })),
    });
    await page();
    world.toB();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => {
      expect(screen.getByText(NUMBER_B)).toBeVisible();
    });
    await choose(user, 'Confirmed');
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).contact_version).toBe(VERSION_B);
  });

  // Break caught (B9-02): the form submitted by another way than the button (Enter in a field, a script) sending a draft about details that are not the parcel's now.
  it('sends nothing when the form is submitted by any other way than the two acts while it is out of date', async () => {
    const world = moving();
    const { user, container } = open(WORK_KEYS, { [RECORD]: world.handler });
    await page();
    await choose(user, 'Confirmed');
    world.toB();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`);
    const form = container.querySelector('form');
    if (form === null) throw new Error('The call form is not on the page.');
    fireEvent.submit(form);
    // A call that began would have put the form to work at once; and, given the time a request takes to leave, none did.
    expect(form).not.toHaveAttribute('aria-busy', 'true');
    await new Promise((resolve) => {
      setTimeout(resolve, 150);
    });
    expect(sent(ATTEMPT)).toHaveLength(0);
  });

  // Break caught (B9-02): a warning that names only the number, so that a changed place or day is called "nothing"; or a warning that names a fact that did not change.
  it('names the place and the promised day when they changed, and only what changed', async () => {
    let now: 'A' | 'B' = 'A';
    const { user } = open(WORK_KEYS, {
      [RECORD]: () =>
        json(
          200,
          now === 'A'
            ? record()
            : record({
                contact_version: VERSION_B,
                card: fullCard({
                  destination: location('9 Palm Close, Accra'),
                  committed_date: '2026-12-21',
                }),
              }),
        ),
    });
    await page();
    await choose(user, 'Confirmed');
    now = 'B';
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    expect(
      await screen.findByText(
        'The place was 12 Palm Road, Accra, Opposite the pharmacy and is now 9 Palm Close, Accra, Opposite the pharmacy.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText('The promised day was 2026-12-19 and is now 2026-12-21.'),
    ).toBeVisible();
    expect(screen.queryByText(/The number was/)).toBeNull();
  });

  // Break caught (B9-02): a version that moved for a reason the page cannot name told as a change of the number.
  it('says another detail changed when the version moved and the number, the place and the day did not', async () => {
    let now: 'A' | 'B' = 'A';
    const { user } = open(WORK_KEYS, {
      [RECORD]: () => json(200, record(now === 'A' ? {} : { contact_version: VERSION_B })),
    });
    await page();
    await choose(user, 'Confirmed');
    now = 'B';
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    expect(await screen.findByText('Another detail of the parcel changed.')).toBeVisible();
    expect(screen.queryByText(/The number was/)).toBeNull();
    expect(screen.getByRole('button', { name: NEW_CALL })).toBeVisible();
  });
});

describe('after a call is recorded', () => {
  // Break caught (B9-02): the sender's notices left as they were read before the call, so that what the call did to them (a place changed, a notice sent) is not on the page until the officer asks.
  it('reads the contacts and the sender’s notices again, beside the record it wrote', async () => {
    const { user } = open(SENDER_KEYS, {
      [EXCEPTION]: () => json(200, exception()),
      [ATTEMPT]: () => json(201, record({ state: 'CONFIRMED' })),
    });
    await page();
    await screen.findByRole('heading', { name: 'Calls so far' });
    await waitFor(() => {
      expect(sent(EXCEPTION)).toHaveLength(1);
    });
    expect(sent(CONTACTS)).toHaveLength(1);
    await choose(user, 'Confirmed');
    await recordTheCall(user);
    expect(await screen.findByText(/The call is recorded/)).toBeVisible();
    await waitFor(() => {
      expect(sent(EXCEPTION)).toHaveLength(2);
    });
    expect(sent(CONTACTS)).toHaveLength(2);
    // The record itself is the answer the call gave: it was written and not read.
    expect(sent(RECORD)).toHaveLength(1);
  });

  // Break caught (B9-02): the sender's notices asked for by an officer who may not read them.
  it('asks for no notices when the officer may not read them', async () => {
    const { user } = open(WORK_KEYS, {
      [ATTEMPT]: () => json(201, record({ state: 'CONFIRMED' })),
    });
    await page();
    await choose(user, 'Confirmed');
    await recordTheCall(user);
    expect(await screen.findByText(/The call is recorded/)).toBeVisible();
    await waitFor(() => {
      expect(sent(CONTACTS)).toHaveLength(2);
    });
    expect(sent(EXCEPTION)).toHaveLength(0);
  });
});

/**
 * **A call that reached the recipient and agreed nothing** (Batch 11, finding 01 of the independent review of Batch 10). The recipient answered and nothing workable was agreed (they leave the office at
 * 2 pm, which the route cannot do; no other place, person or day). The officer must be able to say exactly that: the contract takes it as a reschedule that names no day, and the API holds the parcel for the
 * office, leaves the day where it was, records no missed call and no refusal (`place-agreement.db.test.ts`: "insists on a time and agrees no alternative"). The form sends the version, the outcome and the
 * note, and nothing else.
 */
describe('a call that reached the recipient and agreed nothing', () => {
  const NOTE = 'Leaves the office at 2 pm; the route cannot do that';
  const heldAnswer = () =>
    json(
      201,
      record({
        state: 'DETAILS_CORRECTION_REQUIRED',
        confirmation_attempts: [
          attempt({
            outcome: 'reschedule',
            reason_code: null,
            reason_label: null,
            note: NOTE,
            requested_date: null,
          }),
        ],
      }),
    );

  // Break caught (finding 01): no way to say it (the form insisted on a day, so the officer chose an outcome that misrepresents the conversation), or a day, a place or an agreement sent that nobody agreed.
  it('is one request: the version, the outcome and the note, under one key, with nothing asked of a day, a place or a receiver', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: heldAnswer });
    await page();
    await choose(user, 'No arrangement agreed');
    // The choice says what it means, and nothing of a day, a place, an agreement or a time is asked for.
    expect(screen.getByText(CALL_WORDS.noArrangement.help)).toBeVisible();
    expect(screen.queryByRole('group', { name: /The day they asked for/ })).toBeNull();
    expect(
      screen.queryByRole('textbox', { name: /The address they gave|The new place/ }),
    ).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'A landmark' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /A receiver named/ })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /amount the recipient was told/i })).toBeNull();
    expect(routeTick()).toBeNull();
    expect(screen.queryByLabelText(/time/i)).toBeNull();
    await user.type(noteField(), NOTE);
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    const body = await bodyOf();
    expect(body).toEqual({ contact_version: VERSION_A, outcome: 'reschedule', note: NOTE });
    expect(Object.keys(body).toSorted()).toEqual(['contact_version', 'note', 'outcome']);
    expect(sent(ATTEMPT)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
    // What the page then says is what the server answered, in the words of a reached call: held for the office, never a missed or a refused one.
    expect(await screen.findByText(/The call is recorded/)).toBeVisible();
    expect(
      await screen.findByText(`Ama Mensah. ${CALL_WORDS.noArrangement.sentence}`),
    ).toBeVisible();
  });

  // Break caught (finding 01): a parcel held with no word of why, or the note left optional for the one choice whose note is all the office will read.
  it('asks for the note before anything is sent', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: heldAnswer });
    await page();
    // Another outcome takes a note if the officer has one; this one is the only explanation the held parcel will have.
    await choose(user, 'Confirmed');
    expect(noteField()).not.toBeRequired();
    await choose(user, 'No arrangement agreed');
    expect(noteField()).toBeRequired();
    await recordTheCall(user);
    expect(await screen.findByText(CALL_WORDS.noArrangement.noteNeeded)).toBeVisible();
    expect(sent(ATTEMPT)).toHaveLength(0);
    await user.type(noteField(), NOTE);
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
  });

  // Break caught (finding 01): the day, the place, the agreement or the reason typed under another outcome and left behind, sent with a call that agreed none of them.
  it('sends nothing that was typed under another outcome', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: heldAnswer });
    await page();
    await choose(user, 'Asked for another day');
    await typeDay(user, '21122026');
    await user.type(
      screen.getByRole('textbox', { name: /The new place, if they gave one/ }),
      'Office Tower, fourth floor',
    );
    await tickRoute(user);
    await typeAmount(user, '35');
    await user.type(receiverName(), 'Esi Owusu');
    await user.type(receiverNumber(), '0244000111');
    await choose(user, 'No arrangement agreed');
    await user.type(noteField(), NOTE);
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'reschedule',
      note: NOTE,
    });
  });

  // Break caught (finding 01): the day made optional for every reschedule, so that a dated reschedule is recorded with no day.
  it('leaves the other outcome that names a day asking for its day', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: heldAnswer });
    await page();
    await choose(user, 'Asked for another day');
    await user.type(noteField(), NOTE);
    await recordTheCall(user);
    expect(await screen.findByText('Enter the day the recipient asked for.')).toBeVisible();
    expect(sent(ATTEMPT)).toHaveLength(0);
  });
});

const OFFICER_CALLING = {
  actor_type: 'OPS',
  actor_id: 'd1d2d3d4-e1e2-4f1f-8a1a-b1b2b3b4b5b6',
  mine: true,
  claimed_at: '2026-12-19T08:40:00.000Z',
  expires_at: '2026-12-19T08:50:00.000Z',
  takeover: false,
};
const RIDER_CALLING = { ...OFFICER_CALLING, actor_type: 'RIDER', mine: false };

/** The record as the officer sees it before the call, the claim that answers, and the moment the number is another one: by the time the page reads the record again the details are B's. */
function startable(who: 'nobody' | 'rider' | 'me' = 'nobody') {
  let version: 'A' | 'B' = 'A';
  let caller: Record<string, unknown> | undefined =
    who === 'rider' ? RIDER_CALLING : who === 'me' ? OFFICER_CALLING : undefined;
  return {
    record: () => {
      const more = caller === undefined ? {} : { current_caller: caller };
      return json(200, version === 'A' ? record(more) : movedRecord(more));
    },
    /** The claim is answered, and the details have moved by the time the record is read again. */
    claim: () => {
      version = 'B';
      caller = OFFICER_CALLING;
      return json(200, {
        order_ids: [ORDER_A],
        actor_type: 'OPS',
        claimed_at: OFFICER_CALLING.claimed_at,
        expires_at: OFFICER_CALLING.expires_at,
        takeover: who === 'rider',
      });
    },
    move: () => {
      version = 'B';
    },
    /** The claim stands: the record says the officer is calling, on whatever version it has. */
    callerIsMe: () => {
      caller = OFFICER_CALLING;
    },
  };
}
const SUPERSEDED = () => refusal(409, 'STATE_CONFLICT', { rule: 'contact_superseded' });

/** What a claim answers when it is made: the officer is calling now. */
const claimedAnswer = (takeover = false): Response =>
  json(200, {
    order_ids: [ORDER_A],
    actor_type: 'OPS',
    claimed_at: OFFICER_CALLING.claimed_at,
    expires_at: OFFICER_CALLING.expires_at,
    takeover,
  });

/**
 * Answers that wait for the test: a request is held until `release` gives it what to answer, in the order they were asked for. What the page reads while an act of the officer is on its way, and in
 * what order, is then the test's to arrange (a controlled rerender at a moment the test chooses).
 */
function gate() {
  const waiting: ((response: Response) => void)[] = [];
  return {
    handler: (): Promise<Response> =>
      new Promise<Response>((resolve) => {
        waiting.push(resolve);
      }),
    pending: (): number => waiting.length,
    release: (response: Response): void => {
      waiting.shift()?.(response);
    },
  };
}

/**
 * **A call is about the details it was started about** (Batch 11, finding 03). The version a call names was bound at the first thing chosen, so a call started about A and first answered after B appeared
 * would have been recorded as a call about B. It is bound when the call is started or taken over (a form with nothing in it is still an active call, and goes stale when the record moves), and at the first
 * answer only for a call nobody started.
 */
describe('a call is bound to the details it was started about', () => {
  // Break caught (finding 03): a call started about the number shown, the record read again before the first answer is typed, and the call then recorded under the new number's version.
  it('is bound when it is started: the record moving before anything is typed is told, and the call goes under the version it was started about', async () => {
    const world = startable();
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.record,
      [CLAIM]: world.claim,
      [ATTEMPT]: SUPERSEDED,
    });
    await page();
    await user.click(screen.getByRole('button', { name: 'Start the call' }));
    // The details changed while the call was being started, and nothing was typed: the warning is there already.
    expect(
      await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`),
    ).toBeVisible();
    expect(screen.getByText(CALL_WORDS.begun.about)).toBeVisible();
    // With nothing typed there is nothing to record as a call about the earlier details: only a new call is offered.
    expect(screen.queryByRole('button', { name: EARLIER })).toBeNull();
    expect(screen.getByRole('button', { name: NEW_CALL })).toBeVisible();
    // The officer spoke to the number they were shown, and says how it went.
    await choose(user, 'Confirmed');
    await user.type(noteField(), 'The recipient confirmed by voice');
    expect(screen.queryByRole('button', { name: 'Record the call' })).toBeNull();
    await user.click(screen.getByRole('button', { name: EARLIER }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'confirmed',
      note: 'The recipient confirmed by voice',
    });
  });

  // Break caught (finding 03): the same for a call taken over from someone else, which is another way a call is started.
  it('is bound when it is taken over, in the same way', async () => {
    const world = startable('rider');
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.record,
      [CLAIM]: world.claim,
      [ATTEMPT]: SUPERSEDED,
    });
    await page();
    await user.click(await screen.findByRole('button', { name: 'Take the call over' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Take this call over?' });
    await user.click(within(dialog).getByRole('button', { name: 'Take the call over' }));
    expect(
      await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`),
    ).toBeVisible();
    expect(screen.getByText(CALL_WORDS.begun.about)).toBeVisible();
    await choose(user, 'Confirmed');
    await user.click(screen.getByRole('button', { name: EARLIER }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({ contact_version: VERSION_A, outcome: 'confirmed' });
  });

  // The test that stood here held the opposite of finding C of the independent review of Batch 11 (a call bound to the page as it reads when the claim is ANSWERED): it is replaced by
  // 'a call is about the details the officer saw when they pressed the act that started it', below.

  // Break caught (finding 03): a call the officer already held when the page opened (begun on another page) first answered after the record moved, recorded under the number it was not about.
  it('is bound to the details the page opened on when the officer already held the call', async () => {
    const world = startable('me');
    const { user } = open(WORK_KEYS, { [RECORD]: world.record, [ATTEMPT]: SUPERSEDED });
    await page();
    expect(screen.queryByRole('button', { name: 'Start the call' })).toBeNull();
    world.move();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    expect(
      await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`),
    ).toBeVisible();
    await choose(user, 'Confirmed');
    await user.click(screen.getByRole('button', { name: EARLIER }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).contact_version).toBe(VERSION_A);
  });

  // Break caught (finding 03): a call that was never started (the claim refused) bound all the same, so that it goes stale for details the officer never began a call about.
  it('binds nothing when the call could not be started, and binds at the first answer as before', async () => {
    const world = startable();
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.record,
      [CLAIM]: () => refusal(409, 'STATE_CONFLICT', { rule: 'claimed' }),
      [ATTEMPT]: () => json(201, movedRecord({ state: 'CONFIRMED' })),
    });
    await page();
    await user.click(screen.getByRole('button', { name: 'Start the call' }));
    expect(await screen.findByText(/Someone else is calling this recipient/)).toBeVisible();
    world.move();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => {
      expect(screen.getByText(NUMBER_B)).toBeVisible();
    });
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    await choose(user, 'Confirmed');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).contact_version).toBe(VERSION_B);
  });

  // Break caught (finding 03): a new call begun from the warning of a call with nothing typed that still names the old version, or that leaves the warning on.
  it('can be begun again about the details as they are now, with nothing typed to clear', async () => {
    const world = startable();
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.record,
      [CLAIM]: world.claim,
      [ATTEMPT]: () => json(201, movedRecord({ state: 'CONFIRMED' })),
    });
    await page();
    await user.click(screen.getByRole('button', { name: 'Start the call' }));
    await user.click(await screen.findByRole('button', { name: NEW_CALL }));
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    expect(screen.getAllByRole('radio')[0]).toHaveFocus();
    await choose(user, 'Confirmed');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({ contact_version: VERSION_B, outcome: 'confirmed' });
  });

  // Break caught (finding 03): a call begun and then moved on (the record unchanged) warned about for nothing.
  it('says nothing when the call was started and the record has not moved', async () => {
    const { user } = open(WORK_KEYS, {
      [CLAIM]: () =>
        json(200, {
          order_ids: [ORDER_A],
          actor_type: 'OPS',
          claimed_at: OFFICER_CALLING.claimed_at,
          expires_at: OFFICER_CALLING.expires_at,
          takeover: false,
        }),
    });
    await page();
    await user.click(screen.getByRole('button', { name: 'Start the call' }));
    await waitFor(() => {
      expect(sent(CLAIM)).toHaveLength(1);
    });
    await waitFor(() => {
      expect(sent(RECORD).length).toBeGreaterThan(1);
    });
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    expect(screen.getByRole('radio', { name: 'Confirmed' })).toBeEnabled();
  });
});

/**
 * **A call is about the details the officer saw when they pressed the act that started it** (Batch 12, finding C of the independent review of Batch 11). A start or a takeover is asked about one version
 * of the facts and answered some time later. If the record is read again and shows another version before the answer, the call is still the one the officer decided on when they pressed: the draft is bound to
 * those details, the page says what changed, and **nothing a later read shows is adopted without the officer's own act** (a new call about the details as they are now). A call that could not be started binds
 * nothing; a start pressed again is a new act with its own details; a takeover is the question that was asked, so its retry repeats it and keeps its details. Each test holds the answer back and lets the
 * record be read again at a moment it chooses (`gate`). This replaces the Batch 11 rule that bound the call to the page as it read when the claim was answered.
 */
describe('a call is about the details the officer saw when they pressed the act that started it', () => {
  /** The officer presses *Start the call* on number A; the claim is held back; the record is read again and shows number B; then the claim is answered. */
  async function startedOnAReadAsB(
    user: User,
    world: ReturnType<typeof startable>,
    claim: ReturnType<typeof gate>,
  ): Promise<void> {
    await page();
    await user.click(screen.getByRole('button', { name: 'Start the call' }));
    await waitFor(() => {
      expect(claim.pending()).toBe(1);
    });
    world.move();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => {
      expect(screen.getByText(NUMBER_B)).toBeVisible();
    });
    // The call has not begun: nothing is said of it yet.
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    world.callerIsMe();
    claim.release(claimedAnswer());
  }

  // Break caught (finding C): a call bound to the record as it reads when the claim is ANSWERED, so that an empty draft started on number A is bound to number B, and a call to A is recorded as a call about B.
  it('is bound to the page as it was when Start the call was pressed, not as it reads when the claim is answered', async () => {
    const world = startable();
    const claim = gate();
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.record,
      [CLAIM]: claim.handler,
      [ATTEMPT]: SUPERSEDED,
    });
    await startedOnAReadAsB(user, world, claim);
    // The call began on number A: the warning is there as soon as the claim is answered, nothing is typed, and the one way on is a new call about the details as they are now.
    expect(
      await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`),
    ).toBeVisible();
    expect(screen.getByText(CALL_WORDS.begun.about)).toBeVisible();
    expect(screen.getByRole('button', { name: NEW_CALL })).toBeVisible();
    expect(screen.queryByRole('button', { name: EARLIER })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record the call' })).toBeNull();
    // What the officer says of the call is about number A: it goes under A's version, as a call about the earlier details, which the server keeps as history.
    await choose(user, 'Confirmed');
    await user.type(noteField(), 'The recipient confirmed by voice');
    expect(screen.queryByRole('button', { name: 'Record the call' })).toBeNull();
    await user.click(screen.getByRole('button', { name: EARLIER }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'confirmed',
      note: 'The recipient confirmed by voice',
    });
    await alertSaying(/The details changed while you were calling. This call was kept as history/);
  });

  // Break caught (finding C): the details a later read shows adopted by the draft on their own (a read, or typing), so that the warning goes and the call is sent about details the officer never called about.
  it('adopts the details the page shows now only when the officer starts a new call', async () => {
    const world = startable();
    const claim = gate();
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.record,
      [CLAIM]: claim.handler,
      [ATTEMPT]: () => json(201, movedRecord({ state: 'CONFIRMED' })),
    });
    await startedOnAReadAsB(user, world, claim);
    await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`);
    // Another read of the same version, and an answer typed, change nothing: the call is still about number A.
    const reads = sent(RECORD).length;
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => {
      expect(sent(RECORD).length).toBeGreaterThan(reads);
    });
    await choose(user, 'Confirmed');
    expect(screen.getByText(/The details changed after you began this call/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Record the call' })).toBeNull();
    expect(sent(ATTEMPT)).toHaveLength(0);
    // The officer's own act: a new call about the details as they are now, which names number B's version.
    await user.click(screen.getByRole('button', { name: NEW_CALL }));
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    await choose(user, 'Confirmed');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({ contact_version: VERSION_B, outcome: 'confirmed' });
  });

  // Break caught (finding C): a call bound when the button is pressed, before the claim has been answered, so that a claim that fails leaves a call bound to details the officer never called about.
  it('binds nothing when the claim is refused, whatever the page read while it was on its way', async () => {
    const world = startable();
    const claim = gate();
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.record,
      [CLAIM]: claim.handler,
      [ATTEMPT]: () => json(201, movedRecord({ state: 'CONFIRMED' })),
    });
    await page();
    await user.click(screen.getByRole('button', { name: 'Start the call' }));
    await waitFor(() => {
      expect(claim.pending()).toBe(1);
    });
    world.move();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => {
      expect(screen.getByText(NUMBER_B)).toBeVisible();
    });
    claim.release(refusal(409, 'STATE_CONFLICT', { rule: 'claimed' }));
    expect(await screen.findByText(/Someone else is calling this recipient/)).toBeVisible();
    // No call began: nothing was recorded, nothing is said of changed details, and an answer given now is about the page as it reads, as for a call nobody started.
    expect(sent(ATTEMPT)).toHaveLength(0);
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    await choose(user, 'Confirmed');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).contact_version).toBe(VERSION_B);
  });

  // Break caught (finding C): the details of the first press kept for the second, so that a start pressed again on the page as it reads now is bound to details the officer no longer has in front of them.
  it('is about the page as it is when Start the call is pressed again after a refusal', async () => {
    const world = startable();
    let claims = 0;
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.record,
      [CLAIM]: () => {
        claims += 1;
        if (claims === 1) return refusal(409, 'STATE_CONFLICT', { rule: 'claimed' });
        world.callerIsMe();
        return claimedAnswer();
      },
      [ATTEMPT]: () => json(201, movedRecord({ state: 'CONFIRMED' })),
    });
    await page();
    await user.click(screen.getByRole('button', { name: 'Start the call' }));
    expect(await screen.findByText(/Someone else is calling this recipient/)).toBeVisible();
    // The officer reads the record again and sees number B, then presses the button again: that press is the act, and it is about number B.
    world.move();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => {
      expect(screen.getByText(NUMBER_B)).toBeVisible();
    });
    await user.click(screen.getByRole('button', { name: 'Start the call' }));
    await waitFor(() => {
      expect(sent(CLAIM)).toHaveLength(2);
    });
    // The record says the officer is calling now; the call began on number B, which is the page as it still reads.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Start the call' })).toBeNull();
    });
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    await choose(user, 'Confirmed');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({ contact_version: VERSION_B, outcome: 'confirmed' });
  });

  // Break caught (finding C): a start that makes a fuss when nothing changed (a warning on a call whose record is the one it began on), or loses the version the call names.
  it('is about the details as they are, with no warning, when nothing moved while the claim was on its way', async () => {
    const world = startable();
    const claim = gate();
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.record,
      [CLAIM]: claim.handler,
      [ATTEMPT]: () => json(201, record({ state: 'CONFIRMED' })),
    });
    await page();
    await user.click(screen.getByRole('button', { name: 'Start the call' }));
    await waitFor(() => {
      expect(claim.pending()).toBe(1);
    });
    // The record is read again while the claim is on its way, and is the version it was.
    const reads = sent(RECORD).length;
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => {
      expect(sent(RECORD).length).toBeGreaterThan(reads);
    });
    world.callerIsMe();
    claim.release(claimedAnswer());
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Start the call' })).toBeNull();
    });
    expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
    expect(screen.getByRole('radio', { name: 'Confirmed' })).toBeEnabled();
    await choose(user, 'Confirmed');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({ contact_version: VERSION_A, outcome: 'confirmed' });
  });

  /**
   * A takeover is asked in two steps (the button, then the question), and **the details are those of the page when the officer asked to take the call over**: a read that lands behind the question, or while
   * the claim is on its way, is a later read. The record is read once more by a press made before the question was opened, so that the read lands at the moment the test chooses.
   */
  describe('and a takeover', () => {
    /** The page of a call the rider holds: its second read is held back until the test lets it land, and every other read answers at once. */
    function riderCalling() {
      const world = startable('rider');
      const late = gate();
      let reads = 0;
      return {
        world,
        late,
        record: (): Response | Promise<Response> => {
          reads += 1;
          return reads === 2 ? late.handler() : world.record();
        },
        /** The record moves to number B and the read held back lands. */
        land: (): void => {
          world.move();
          late.release(world.record());
        },
      };
    }
    const askToTakeOver = async (user: User): Promise<HTMLElement> => {
      await user.click(await screen.findByRole('button', { name: 'Take the call over' }));
      return screen.findByRole('alertdialog', { name: 'Take this call over?' });
    };
    const confirmIn = (user: User, dialog: HTMLElement) =>
      user.click(within(dialog).getByRole('button', { name: 'Take the call over' }));
    /** The officer presses *Read again* (the read is held back), then asks to take the call over while the page still shows number A. */
    async function readingThenAsking(user: User, scene: ReturnType<typeof riderCalling>) {
      await page();
      await user.click(screen.getByRole('button', { name: 'Read again' }));
      await waitFor(() => {
        expect(scene.late.pending()).toBe(1);
      });
      return askToTakeOver(user);
    }

    // Break caught (finding C): the takeover bound to the record as it reads when the claim is answered, so that a call taken over on number A is recorded as a call about number B.
    it('is bound to the page as it was when the takeover was asked, not as it reads when the claim is answered', async () => {
      const scene = riderCalling();
      const claim = gate();
      const { user } = open(WORK_KEYS, {
        [RECORD]: scene.record,
        [CLAIM]: claim.handler,
        [ATTEMPT]: SUPERSEDED,
      });
      const dialog = await readingThenAsking(user, scene);
      await confirmIn(user, dialog);
      await waitFor(() => {
        expect(claim.pending()).toBe(1);
      });
      // The read lands while the claim is on its way: the page shows number B, and the claim is not answered yet.
      scene.land();
      await waitFor(() => {
        expect(screen.getByText(NUMBER_B)).toBeVisible();
      });
      scene.world.callerIsMe();
      claim.release(claimedAnswer(true));
      expect(
        await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`),
      ).toBeVisible();
      expect(screen.getByText(CALL_WORDS.begun.about)).toBeVisible();
      expect(screen.getByRole('button', { name: NEW_CALL })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Record the call' })).toBeNull();
      await choose(user, 'Confirmed');
      await user.click(screen.getByRole('button', { name: EARLIER }));
      await waitFor(() => {
        expect(sent(ATTEMPT)).toHaveLength(1);
      });
      expect(await bodyOf()).toEqual({ contact_version: VERSION_A, outcome: 'confirmed' });
    });

    // Break caught (finding C): the details taken when the question is confirmed, so that a read that landed behind the open question is taken for what the officer saw when they asked.
    it('is bound to the page as it was when the officer asked to take the call over, though a read lands while the question is open', async () => {
      const scene = riderCalling();
      const { user } = open(WORK_KEYS, {
        [RECORD]: scene.record,
        [CLAIM]: () => {
          scene.world.callerIsMe();
          return claimedAnswer(true);
        },
        [ATTEMPT]: SUPERSEDED,
      });
      const dialog = await readingThenAsking(user, scene);
      scene.land();
      await waitFor(() => {
        expect(screen.getByText(NUMBER_B)).toBeVisible();
      });
      await confirmIn(user, dialog);
      expect(
        await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`),
      ).toBeVisible();
      expect(screen.getByRole('button', { name: NEW_CALL })).toBeVisible();
      await choose(user, 'Confirmed');
      await user.click(screen.getByRole('button', { name: EARLIER }));
      await waitFor(() => {
        expect(sent(ATTEMPT)).toHaveLength(1);
      });
      expect((await bodyOf()).contact_version).toBe(VERSION_A);
    });

    // Break caught (finding C): a takeover that is refused leaving a call bound all the same.
    it('binds nothing when the takeover is refused', async () => {
      const scene = riderCalling();
      const { user } = open(WORK_KEYS, {
        [RECORD]: scene.record,
        [CLAIM]: () => refusal(403, 'PERMISSION_DENIED'),
        [ATTEMPT]: () => json(201, movedRecord({ state: 'CONFIRMED' })),
      });
      const dialog = await readingThenAsking(user, scene);
      await confirmIn(user, dialog);
      await waitFor(() => {
        expect(sent(CLAIM)).toHaveLength(1);
      });
      expect(await within(dialog).findByRole('alert')).toBeVisible();
      // The officer leaves the question, and the page reads number B: nothing began, so nothing is said of changed details, and an answer given now is about the page as it reads.
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      scene.land();
      await waitFor(() => {
        expect(screen.getByText(NUMBER_B)).toBeVisible();
      });
      expect(sent(ATTEMPT)).toHaveLength(0);
      expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
      await choose(user, 'Confirmed');
      await recordTheCall(user);
      await waitFor(() => {
        expect(sent(ATTEMPT)).toHaveLength(1);
      });
      expect((await bodyOf()).contact_version).toBe(VERSION_B);
    });

    // Break caught (finding C): a lost answer tried again as a new act, bound to the page as it reads at the retry: the act the officer repeats is the one they asked for.
    it('keeps the details it was asked about when a lost answer is tried again', async () => {
      const scene = riderCalling();
      let claims = 0;
      const { user } = open(WORK_KEYS, {
        [RECORD]: scene.record,
        [CLAIM]: () => {
          claims += 1;
          if (claims === 1) return Promise.reject(new TypeError('Failed to fetch'));
          scene.world.callerIsMe();
          return Promise.resolve(claimedAnswer(true));
        },
        [ATTEMPT]: SUPERSEDED,
      });
      const dialog = await readingThenAsking(user, scene);
      await confirmIn(user, dialog);
      await within(dialog).findByText(/We could not confirm whether this was done/);
      // The read lands while the answer is in doubt: the page shows number B behind the question, which is still open.
      scene.land();
      await waitFor(() => {
        expect(screen.getByText(NUMBER_B)).toBeVisible();
      });
      await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
      expect(
        await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`),
      ).toBeVisible();
      expect(sent(CLAIM)).toHaveLength(2);
      await choose(user, 'Confirmed');
      await user.click(screen.getByRole('button', { name: EARLIER }));
      await waitFor(() => {
        expect(sent(ATTEMPT)).toHaveLength(1);
      });
      expect((await bodyOf()).contact_version).toBe(VERSION_A);
    });

    // Break caught (finding C): a takeover that warns when nothing changed, or loses the version the call names.
    it('is about the details as they are, with no warning, when nothing moved while it was on its way', async () => {
      const scene = riderCalling();
      const claim = gate();
      const { user } = open(WORK_KEYS, {
        [RECORD]: scene.record,
        [CLAIM]: claim.handler,
        [ATTEMPT]: () => json(201, record({ state: 'CONFIRMED' })),
      });
      const dialog = await readingThenAsking(user, scene);
      await confirmIn(user, dialog);
      await waitFor(() => {
        expect(claim.pending()).toBe(1);
      });
      // The read that was held back lands on the same version, and then the claim is answered.
      scene.late.release(scene.world.record());
      scene.world.callerIsMe();
      claim.release(claimedAnswer(true));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).toBeNull();
      });
      await waitFor(() => {
        expect(screen.getByRole('radio', { name: 'Confirmed' })).toBeEnabled();
      });
      expect(screen.queryByText(/The details changed after you began this call/)).toBeNull();
      await choose(user, 'Confirmed');
      await recordTheCall(user);
      await waitFor(() => {
        expect(sent(ATTEMPT)).toHaveLength(1);
      });
      expect(await bodyOf()).toEqual({ contact_version: VERSION_A, outcome: 'confirmed' });
    });
  });
});

/**
 * **What a call settled is about the place, the day and the answer it was said for** (Batch 11, finding 03). The route tick, the amount told and the receiver named were typed about a place; the API may apply an
 * agreed place by itself, so the tick of the first place must never confirm a second one. A change of the place, the day or the answer takes the tick away and holds the amount and the receiver: what was
 * typed stays on the form and is not sent until the officer says it still applies, changes it or clears it.
 */
describe('what a call settled is about the place and the day it was said for', () => {
  const STILL_APPLIES = CALL_WORDS.review.stillApplies;
  const stillApplies = () => screen.getByRole('button', { name: STILL_APPLIES });
  const replaceAddress = async (user: User, text: string) => {
    await user.clear(addressField());
    await user.type(addressField(), text);
  };

  // Break caught (finding 03), reproduced by the review: a change from First to Second that still sent the tick of the first place and GHS 35, which the API may apply by itself as a place nobody agreed to.
  it('does not send the tick or the amount of the first place with the second, and says so', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'First');
    await typeAmount(user, '35.00');
    await tickRoute(user);
    expect(routeTick()).toBeChecked();
    await replaceAddress(user, 'Second');
    // The tick is gone and the officer is told so; what they typed for the amount is kept on the form.
    expect(routeTick()).not.toBeChecked();
    expect(screen.getByText(CALL_WORDS.review.routeRemoved)).toBeVisible();
    expect(amountField()).toHaveValue('35.00');
    expect(screen.getByText(CALL_WORDS.review.amountHeld)).toBeVisible();
    // The held amount is not sent, and the call is not made behind the officer's back.
    await recordTheCall(user);
    expect(await screen.findByText(CALL_WORDS.review.amountNeedsCheck)).toBeVisible();
    expect(sent(ATTEMPT)).toHaveLength(0);
    // The officer says the amount still applies. The recipient's yes went with the first place, so the figure is not ready until the officer says what the recipient said to it for this one.
    await user.click(stillApplies());
    await recordTheCall(user);
    expect(await screen.findByText(CALL_WORDS.agreed.amountNeedsAnswer('GHS 35.00'))).toBeVisible();
    expect(sent(ATTEMPT)).toHaveLength(0);
    // Then it goes, with the second place and no tick.
    await user.click(screen.getByRole('radio', { name: 'Yes, they agreed to pay it' }));
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    const body = await bodyOf();
    expect(body).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Second' },
      agreement: { agreed_by: 'RECIPIENT', amount_due_minor: 3500 },
    });
    expect(JSON.stringify(body)).not.toContain('route_workable');
  });

  // Break caught (finding 03): the old tick restored by clearing the address and typing it again.
  it('does not give the tick back when the address is cleared and the same one is typed again', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower');
    await tickRoute(user);
    await user.clear(addressField());
    await user.type(addressField(), 'Office Tower');
    expect(addressField()).toHaveValue('Office Tower');
    expect(routeTick()).not.toBeChecked();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Office Tower' },
    });
  });

  // Break caught (finding 03): the old tick and amount restored by choosing another answer and coming back.
  it('does not give the tick back, or release the amount, when another answer is chosen and then the first again', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower');
    await typeAmount(user, '35');
    await tickRoute(user);
    await choose(user, 'Confirmed');
    await choose(user, 'Gave another address');
    expect(addressField()).toHaveValue('Office Tower');
    expect(amountField()).toHaveValue('35');
    expect(routeTick()).not.toBeChecked();
    await recordTheCall(user);
    expect(await screen.findByText(CALL_WORDS.review.amountNeedsCheck)).toBeVisible();
    expect(sent(ATTEMPT)).toHaveLength(0);
  });

  // Break caught (finding 03): a day chosen after the tick of a place (the first day, too) leaving the tick of the route of another day on.
  it('takes the tick away when the day is chosen after it', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Asked for another day');
    await user.type(
      screen.getByRole('textbox', { name: /The new place, if they gave one/ }),
      'Office Tower',
    );
    await tickRoute(user);
    await typeDay(user, '21122026');
    expect(routeTick()).not.toBeChecked();
    expect(screen.getByText(CALL_WORDS.review.routeRemoved)).toBeVisible();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'reschedule',
      requested_date: '2026-12-21',
      corrected_address: { address: 'Office Tower' },
    });
  });

  // Break caught (finding 03): a receiver named for the first place sent with the second, or a hold the officer cannot answer by typing.
  it('holds a receiver named for the first place until the officer types it again or says it still applies', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'First');
    await user.type(receiverName(), 'Esi Owusu');
    await user.type(receiverNumber(), '0244000111');
    await replaceAddress(user, 'Second');
    expect(screen.getByText(CALL_WORDS.review.receiverHeld)).toBeVisible();
    await recordTheCall(user);
    expect(await screen.findByText(CALL_WORDS.review.receiverNeedsCheck)).toBeVisible();
    expect(sent(ATTEMPT)).toHaveLength(0);
    // Typing in the field is the officer's word for it: the hold is down.
    await user.type(receiverNumber(), '5');
    expect(screen.queryByText(CALL_WORDS.review.receiverHeld)).toBeNull();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Second' },
      agreement: {
        agreed_by: 'RECIPIENT',
        receiver: { name: 'Esi Owusu', phone: '02440001115' },
      },
    });
  });

  // Break caught (finding 03): the officer who clears what was held made to say it still applies, or the cleared amount sent anyway.
  it('sends the call with no agreement when the officer clears the amount that was held', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'First');
    await user.type(amountField(), '35');
    await tickRoute(user);
    await replaceAddress(user, 'Second');
    await user.clear(amountField());
    expect(screen.queryByText(CALL_WORDS.review.amountHeld)).toBeNull();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Second' },
    });
  });

  // Break caught (finding 03): the tick taken away when the place is only spaced differently, or the amount held for nothing.
  it('keeps the tick and the amount when the place is only spaced differently', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower');
    await typeAmount(user, '35');
    await tickRoute(user);
    await user.type(addressField(), '  ');
    expect(routeTick()).toBeChecked();
    expect(screen.queryByText(CALL_WORDS.review.amountHeld)).toBeNull();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Office Tower' },
      agreement: { agreed_by: 'RECIPIENT', route_workable: true, amount_due_minor: 3500 },
    });
  });
});

/**
 * **An uncertain retry repeats the call exactly** (Batch 11, finding 03, the third requirement): a lost answer is sent again with the same body and under the same key, and nothing the officer or the
 * record does meanwhile (the details moving, the evidence of the form being reviewed) can change what is retried.
 */
describe('a call whose answer was lost', () => {
  // Break caught (finding 03): the retry built again from the form (which has since taken the tick away for a moved place), so that the same key carries another body.
  it('is sent again with the same body, the same tick and the same key, however the record moved meanwhile', async () => {
    const world = startable();
    let calls = 0;
    const { user } = open(WORK_KEYS, {
      [RECORD]: world.record,
      [ATTEMPT]: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(json(201, movedRecord({ state: 'CONFIRMED' })));
      },
    });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower');
    await typeAmount(user, '35.00');
    await tickRoute(user);
    await recordTheCall(user);
    await alertSaying(/We could not confirm whether this was done/);
    // The record moves and is read again; the form is held as it was sent, and typing into it changes nothing.
    world.move();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`);
    expect(addressField()).toBeDisabled();
    await user.type(addressField(), ' Annex');
    expect(addressField()).toHaveValue('Office Tower');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(2);
    });
    expect(await bodyOf(ATTEMPT, 1)).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Office Tower' },
      agreement: { agreed_by: 'RECIPIENT', route_workable: true, amount_due_minor: 3500 },
    });
    expect(await bodyOf(ATTEMPT, 1)).toEqual(await bodyOf(ATTEMPT, 0));
    expect(sent(ATTEMPT)[1]?.headers.get('Idempotency-Key')).toBe(
      sent(ATTEMPT)[0]?.headers.get('Idempotency-Key'),
    );
  });
});

/**
 * **A hold that names nothing is an officer's to call again** (Batch 12, finding A of the independent review of Batch 11; contract 5.191.0). Ama says she leaves at 2 pm and nothing is agreed, the parcel is held,
 * and she rings back: the officer records what is agreed on that call. The record says so to staff (`held_for_arrangement`, only when so) and **the call is then the same call as any**: the form, one request
 * (`buildAttempt`), the version in force, one key, a retry that repeats key and body. Every other held record waits for the office and is drawn with no form, in the words of the refusal the server would give;
 * a session without the key reads only; the field opens nothing but a held parcel.
 */
describe('a hold in which no arrangement was agreed', () => {
  const followUp = () => screen.queryByText(CALL_WORDS.held.followUp);
  const form = () => screen.queryByRole('radio', { name: 'Confirmed' });

  // Break caught (finding A): a recipient who rings back after a call that agreed nothing cannot be recorded (the form is drawn for no hold), or is drawn a form with no word of why it is there.
  it('draws the call form with the words of the hold above it', async () => {
    open(WORK_KEYS, {}, recordHeldForArrangement());
    await page();
    expect(await screen.findByText(CALL_WORDS.held.followUp)).toBeVisible();
    expect(form()).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Start the call' })).toBeVisible();
    expect(screen.queryByText(CALL_WORDS.held.awaitsOffice)).toBeNull();
    // The words of the record itself stay: the history says nothing was agreed.
    expect(screen.getByText(CALL_WORDS.noArrangement.historyDetail)).toBeVisible();
  });

  // Break caught (finding A): the call from the hold sent as another kind of request (another body, a time, no key, the version of a page read since), or the officer's word lost.
  it('sends the call as any other: one request, the version in force and one key', async () => {
    const { user } = open(
      WORK_KEYS,
      { [ATTEMPT]: () => json(201, record({ state: 'CONFIRMED' })) },
      recordHeldForArrangement(),
    );
    await page();
    await choose(user, 'Confirmed');
    await user.type(noteField(), 'Ama will receive it at the office reception');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'confirmed',
      note: 'Ama will receive it at the office reception',
    });
    expect(sent(ATTEMPT)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
    // What the page then says is what the server answered: the parcel is confirmed and the hold's words are gone.
    expect(await screen.findByText(/The call is recorded/)).toBeVisible();
    expect(await screen.findByText('Ama Mensah. Confirmed.')).toBeVisible();
    expect(followUp()).toBeNull();
  });

  // Break caught (finding A): a lost answer of the call from the hold sent again as a new call (another key or body), which the server would take as a second call.
  it('repeats the key and the body when the answer of the call was lost', async () => {
    let calls = 0;
    const { user } = open(
      WORK_KEYS,
      {
        [ATTEMPT]: () => {
          calls += 1;
          return calls === 1
            ? Promise.reject(new TypeError('Failed to fetch'))
            : Promise.resolve(json(201, record({ state: 'CONFIRMED' })));
        },
      },
      recordHeldForArrangement(),
    );
    await page();
    await choose(user, 'Confirmed');
    await recordTheCall(user);
    await alertSaying(/We could not confirm whether this was done/);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(2);
    });
    expect(await bodyOf(ATTEMPT, 1)).toEqual(await bodyOf(ATTEMPT, 0));
    expect(await bodyOf(ATTEMPT, 1)).toEqual({ contact_version: VERSION_A, outcome: 'confirmed' });
    expect(sent(ATTEMPT)[1]?.headers.get('Idempotency-Key')).toBe(
      sent(ATTEMPT)[0]?.headers.get('Idempotency-Key'),
    );
  });

  // Break caught (finding A): a second call that agrees nothing again takes the form away (so that the next ring cannot be recorded), or loses the word that the call was recorded.
  it('keeps the form and the words when the call agreed nothing again', async () => {
    const { user } = open(
      WORK_KEYS,
      { [ATTEMPT]: () => json(201, recordHeldForArrangement()) },
      recordHeldForArrangement(),
    );
    await page();
    await choose(user, 'No arrangement agreed');
    await user.type(noteField(), 'Still at work; she will ring again');
    await recordTheCall(user);
    expect(await screen.findByText(/The call is recorded/)).toBeVisible();
    expect(await screen.findByText(CALL_WORDS.held.followUp)).toBeVisible();
    expect(form()).toBeEnabled();
  });

  // Break caught (finding A): a hold that waits for Ops (the recipient asked for a day and nothing is decided) drawn a form that the server then refuses, or no word of why there is none.
  it('draws no form for a hold that waits for the office, and says so in the words of the refusal', async () => {
    open(WORK_KEYS, {}, recordHeldForOps());
    await page();
    expect(await screen.findByText(CALL_WORDS.held.awaitsOffice)).toBeVisible();
    expect(form()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start the call' })).toBeNull();
    expect(followUp()).toBeNull();
  });

  // Break caught (finding A): the word that a call was recorded lost once the parcel is held for the office again, because the form that carried it is no longer drawn.
  it('tells a call recorded from the hold that now waits for the office', async () => {
    const { user } = open(
      WORK_KEYS,
      { [ATTEMPT]: () => json(201, recordHeldForOps()) },
      recordHeldForArrangement(),
    );
    await page();
    await choose(user, 'Asked for another day');
    await typeDay(user, '21122026');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await screen.findByText(/The call is recorded/)).toBeVisible();
    expect(await screen.findByText(CALL_WORDS.held.awaitsOffice)).toBeVisible();
    expect(form()).toBeNull();
    expect(followUp()).toBeNull();
  });

  // Break caught (finding A): a session without the key of the calls drawn a form for the hold, or the words that invite a call.
  it('is a reading only for a session without the key of the calls', async () => {
    open(['dispatch.read'], {}, recordHeldForArrangement());
    await page();
    expect(
      await screen.findByText(/Your account can’t work the calls to recipients/),
    ).toBeVisible();
    expect(form()).toBeNull();
    expect(followUp()).toBeNull();
    expect(screen.queryByText(CALL_WORDS.held.awaitsOffice)).toBeNull();
  });

  // Break caught (finding A): the field taken for a state of its own, so that it opens the form on a parcel the server keeps shut, or shuts the senior queue's exit.
  it('opens nothing but a held parcel: an escalated one keeps the form it had, with no word of a hold', async () => {
    open(
      WORK_KEYS,
      {},
      { state: 'ESCALATED', escalated_at: '2026-12-18T10:00:00.000Z', held_for_arrangement: true },
    );
    await page();
    expect(await screen.findByRole('radio', { name: 'Confirmed' })).toBeEnabled();
    expect(followUp()).toBeNull();
    expect(screen.queryByText(CALL_WORDS.held.awaitsOffice)).toBeNull();
  });
});

/**
 * Who agreed, and whether the amount was agreed (Batch 13, B1 and B2 of the second audit), on the real call form. **A quote is not a consent**: the figure the recipient was told is sent as an agreement only when
 * the officer says the recipient agreed to pay it, and the question is asked in the same call, with the figure in it. **A receiver the recipient named earlier agrees to the place and to nothing else**, by its own
 * contact: the form offers the parcel's active designated receivers by name, never a helper, an ended receiver or a number.
 */
describe('who agreed, and whether the amount was agreed', () => {
  const KOFI = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';
  const receiver = (more: Record<string, unknown> = {}) => ({
    id: KOFI,
    purpose: 'DESIGNATED_RECEIVER',
    name: 'Kofi Boateng',
    phone: '+233245550613',
    source: 'RECIPIENT',
    recorded_at: '2026-12-18T09:00:00.000Z',
    state: 'ACTIVE',
    reconfirmed_for_date: false,
    ...more,
  });
  const withReceivers = (items: readonly unknown[]) => ({
    [CONTACTS]: () => contactsList(items),
    [ATTEMPT]: () => json(201, record()),
  });
  const speakerGroup = () => screen.queryByRole('group', { name: /Who agreed to the place\?/ });
  /** The form of the call: the contacts of the record beside it are another section. */
  const callForm = (): HTMLElement => {
    const form = screen.getByRole('button', { name: 'Record the call' }).closest('form');
    if (form === null) throw new Error('The call form is not on the page.');
    return form;
  };
  const yes = () => screen.getByRole('radio', { name: 'Yes, they agreed to pay it' });
  const no = () =>
    screen.getByRole('radio', { name: 'No, or not yet. It is not recorded as agreed' });

  // Break caught (B2): a quoted figure sent as the recipient's agreement without anyone saying the recipient agreed.
  it('asks, with the figure in the question, whether the recipient agreed to pay it, and sends nothing until it is answered', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    expect(screen.queryByRole('group', { name: /Did the recipient agree to pay/ })).toBeNull();
    await user.type(amountField(), '45');
    expect(
      screen.getByRole('group', { name: /Did the recipient agree to pay GHS 45\.00\?/ }),
    ).toBeVisible();
    await recordTheCall(user);
    expect(await screen.findByText(CALL_WORDS.agreed.amountNeedsAnswer('GHS 45.00'))).toBeVisible();
    expect(sent(ATTEMPT)).toHaveLength(0);
  });

  // Break caught (B2): a figure the recipient did not agree to sent as an agreement, or lost with nothing said of it.
  it('does not send a figure that was not agreed to, asks for the note that says what was said, and sends the call without it', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.type(amountField(), '45');
    await user.click(no());
    await recordTheCall(user);
    expect(await screen.findByText(CALL_WORDS.agreed.amountNotAgreedNote)).toBeVisible();
    expect(sent(ATTEMPT)).toHaveLength(0);
    await user.type(noteField(), 'Told GHS 45; she will ask her sister');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    const body = await bodyOf();
    expect(body).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Office Tower, fourth floor' },
      note: 'Told GHS 45; she will ask her sister',
    });
    expect(JSON.stringify(body)).not.toContain('amount_due_minor');
  });

  // Break caught (B2): an old yes carried to another figure, so that a new quote is taken as agreed.
  it('takes the yes away when the figure is changed, and asks again', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: () => json(201, record()) });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.type(amountField(), '45');
    await user.click(yes());
    expect(yes()).toBeChecked();
    await user.clear(amountField());
    await user.type(amountField(), '50');
    expect(
      screen.getByRole('group', { name: /Did the recipient agree to pay GHS 50\.00\?/ }),
    ).toBeVisible();
    expect(yes()).not.toBeChecked();
    expect(no()).not.toBeChecked();
    await recordTheCall(user);
    expect(await screen.findByText(CALL_WORDS.agreed.amountNeedsAnswer('GHS 50.00'))).toBeVisible();
    expect(sent(ATTEMPT)).toHaveLength(0);
  });

  // Break caught (B1): a receiver's word sent as the recipient's, the receiver given as a name or a number, or the recipient's own fields offered to a receiver.
  it('sends a receiver the recipient named as the one who agreed to the place, by its contact, and offers it no amount and no other receiver to name', async () => {
    const { user } = open(WORK_KEYS, withReceivers([receiver()]));
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    // The recipient is the default: nobody else is named unless the officer says so.
    expect(await screen.findByRole('radio', { name: 'The recipient' })).toBeChecked();
    await user.click(
      screen.getByRole('radio', { name: 'Kofi Boateng, a receiver the recipient named' }),
    );
    expect(screen.queryByRole('textbox', { name: /amount the recipient was told/i })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /A receiver named on the call/ })).toBeNull();
    expect(screen.getByText(CALL_WORDS.agreed.receiverHelp)).toBeVisible();
    await tickRoute(user);
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    const body = await bodyOf();
    expect(body).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Office Tower, fourth floor' },
      agreement: {
        agreed_by: 'DESIGNATED_RECEIVER',
        receiver_contact_id: KOFI,
        route_workable: true,
      },
    });
    // The receiver is known by its contact: its number is nowhere on the call form or in the body (the contacts of the record are the authorised place for it).
    expect(JSON.stringify(body)).not.toContain('0613');
    expect(callForm().textContent).not.toContain('0613');
  });

  // Break caught (B1): the receiver's tick and the recipient's typed amount carried across a change of who spoke.
  it('takes the tick away and holds what was typed for the recipient when the speaker changes', async () => {
    const { user } = open(WORK_KEYS, withReceivers([receiver()]));
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await typeAmount(user, '45');
    await tickRoute(user);
    await screen.findByRole('radio', { name: 'The recipient' });
    await user.click(
      screen.getByRole('radio', { name: 'Kofi Boateng, a receiver the recipient named' }),
    );
    expect(routeTick()).not.toBeChecked();
    expect(screen.getByText(CALL_WORDS.review.routeRemoved)).toBeVisible();
    // Back to the recipient: the figure is still typed, held, and not agreed until the officer says so again.
    await user.click(screen.getByRole('radio', { name: 'The recipient' }));
    expect(amountField()).toHaveValue('45');
    expect(screen.getByText(CALL_WORDS.review.amountHeld)).toBeVisible();
    expect(routeTick()).not.toBeChecked();
  });

  // Break caught (B1): an ended receiver, another parcel's contact, a helper or an alternative line offered as someone who may agree; the unread receivers passed over in silence.
  it('offers only the receivers the recipient named that are still active, never a helper or an ended one, and says what to do for someone else', async () => {
    const { user } = open(
      WORK_KEYS,
      withReceivers([
        receiver(),
        receiver({ id: '6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e', name: 'Esi Owusu', state: 'ENDED' }),
        receiver({
          id: '7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f',
          name: 'Yaw Mensah',
          purpose: 'DIRECTIONS_HELPER',
        }),
        receiver({
          id: '8d9e0f1a-2b3c-4d4e-8f5a-6b7c8d9e0f1a',
          name: 'Ama Line',
          purpose: 'ALTERNATIVE_LINE',
        }),
      ]),
    );
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    const group = await screen.findByRole('group', { name: /Who agreed to the place\?/ });
    expect(
      within(group)
        .getAllByRole('radio')
        .map((each) => each.getAttribute('value')),
    ).toEqual(['RECIPIENT', KOFI]);
    expect(screen.getByText(CALL_WORDS.agreed.someoneElse)).toBeVisible();
    // A confirmed call is not a change of place: nobody is asked who agreed to one.
    await choose(user, 'Confirmed');
    expect(speakerGroup()).toBeNull();
  });

  // Break caught (B1): the choice drawn where there is nobody to choose, or the failure of the read passed over so that the officer thinks nobody was named.
  it('says what to do where no receiver was named, and says so, with a way to try again, where they could not be read', async () => {
    const none = open(WORK_KEYS, withReceivers([]));
    await page();
    await choose(none.user, 'Gave another address');
    await none.user.type(addressField(), 'Office Tower, fourth floor');
    expect(await screen.findByText(CALL_WORDS.agreed.someoneElse)).toBeVisible();
    expect(speakerGroup()).toBeNull();
  });

  it('tells where the receivers could not be read, and offers to read them again', async () => {
    let reads = 0;
    const { user } = open(WORK_KEYS, {
      [CONTACTS]: () => {
        reads += 1;
        return reads === 1
          ? json(500, { code: 'INTERNAL_ERROR', message: 'x', requestId: 'req-contacts' })
          : contactsList([receiver()]);
      },
      [ATTEMPT]: () => json(201, record()),
    });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    expect(await screen.findByText(CALL_WORDS.agreed.receiversFailed)).toBeVisible();
    await user.click(within(callForm()).getByRole('button', { name: CALL_WORDS.agreed.tryAgain }));
    expect(
      await screen.findByRole('radio', { name: 'Kofi Boateng, a receiver the recipient named' }),
    ).toBeVisible();
  });

  const KOFI_NAME = 'Kofi Boateng, a receiver the recipient named';
  const MENSAH = '9e0f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b';
  const NAMELESS = 'af1a2b3c-4d5e-4f6a-9b7c-8d9e0f1a2b3c';

  // Break caught (Batch 14, 02): the receiver who spoke forgotten while the route was not ticked, so that the server took the call for the recipient's.
  it('keeps who spoke when the route has not been ticked, and sends no route', async () => {
    const { user } = open(WORK_KEYS, withReceivers([receiver()]));
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.click(await screen.findByRole('radio', { name: KOFI_NAME }));
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Office Tower, fourth floor' },
      agreement: { agreed_by: 'DESIGNATED_RECEIVER', receiver_contact_id: KOFI },
    });
  });

  // Break caught (Batch 14, 02; the owner's decision 2 of 22 December 2026): a receiver's new day with nobody asked who asked for it, so that it was recorded as the recipient's own; or the receiver told that the day is the recipient's alone.
  it("asks who agreed to a new day as well, sends a receiver's day as the receiver's, and says what a receiver may give", async () => {
    const { user } = open(WORK_KEYS, withReceivers([receiver()]));
    await page();
    await choose(user, 'Asked for another day');
    await typeDay(user, '21122026');
    expect(await screen.findByRole('radio', { name: 'The recipient' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: KOFI_NAME }));
    expect(screen.getByText(CALL_WORDS.agreed.receiverDayHelp)).toBeVisible();
    expect(routeTick()).toBeNull();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'reschedule',
      requested_date: '2026-12-21',
      agreement: { agreed_by: 'DESIGNATED_RECEIVER', receiver_contact_id: KOFI },
    });
  });

  // Break caught (Batch 14, 02): two receivers named alike, or one with no name, offered as the same person, so that the wrong one is recorded as having spoken.
  it('tells receivers named alike, or with no name, apart by the last digits of their numbers, and never shows the number', async () => {
    const { user } = open(
      WORK_KEYS,
      withReceivers([
        receiver(),
        receiver({ id: MENSAH, name: 'Kofi Mensah', phone: '+233245550777' }),
        receiver({ id: NAMELESS, name: null, phone: '+233245550888' }),
      ]),
    );
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    expect(
      await screen.findByRole('radio', { name: `${KOFI_NAME} (number ends 613)` }),
    ).toBeVisible();
    expect(
      screen.getByRole('radio', {
        name: 'Kofi Mensah, a receiver the recipient named (number ends 777)',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('radio', { name: 'A receiver the recipient named (number ends 888)' }),
    ).toBeVisible();
    const text = callForm().textContent;
    for (const digits of ['0613', '0777', '0888', '24555']) expect(text).not.toContain(digits);
    // The one chosen is the one sent, by its contact.
    await user.click(
      screen.getByRole('radio', {
        name: 'Kofi Mensah, a receiver the recipient named (number ends 777)',
      }),
    );
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(((await bodyOf()) as { agreement: { receiver_contact_id: string } }).agreement).toEqual({
      agreed_by: 'DESIGNATED_RECEIVER',
      receiver_contact_id: MENSAH,
    });
  });

  // Break caught (Batch 14, 02): a receiver ended after it was chosen, still sent as the speaker, or the form stuck on it with nobody left to choose.
  it("says where the choice is made, and sends nothing, when the receiver chosen is no longer one of the parcel's, and lets the recipient be chosen again", async () => {
    let items: readonly unknown[] = [receiver()];
    const { user } = open(WORK_KEYS, {
      [CONTACTS]: () => contactsList(items),
      [ATTEMPT]: () => json(201, record()),
    });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.click(await screen.findByRole('radio', { name: KOFI_NAME }));
    items = [receiver({ state: 'ENDED' })];
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    expect(await screen.findByText(CALL_FORM_WORDS.speaker)).toBeVisible();
    await recordTheCall(user);
    expect(sent(ATTEMPT)).toHaveLength(0);
    // What was typed for the place stays, and the way back is the recipient.
    expect(addressField()).toHaveValue('Office Tower, fourth floor');
    await user.click(screen.getByRole('radio', { name: 'The recipient' }));
    expect(screen.queryByText(CALL_FORM_WORDS.speaker)).toBeNull();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Office Tower, fourth floor' },
    });
  });

  // ---- Batch 14's repairs, D3 and D4: who spoke is told apart, and the choice is never a hidden one ----

  /** The receivers' ending digits as the form shows them, and whether a receiver can be chosen. */
  const radioOf = (name: string) => screen.getByRole('radio', { name });

  // Break caught (Batch 14's repairs, D3): two receivers named alike by a name that has no word of three letters ("Ko"), offered as the same person, so that the one who spoke could not be told.
  it('tells receivers with the same short name apart by the last digits of their numbers, and never shows a number', async () => {
    const { user } = open(
      WORK_KEYS,
      withReceivers([
        receiver({ name: 'Ko', phone: '+233245550613' }),
        receiver({ id: MENSAH, name: 'Ko', phone: '+233245550777' }),
      ]),
    );
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    const first = await screen.findByRole('radio', {
      name: 'Ko, a receiver the recipient named (number ends 613)',
    });
    const second = radioOf('Ko, a receiver the recipient named (number ends 777)');
    expect(first).toBeEnabled();
    expect(second).toBeEnabled();
    const text = callForm().textContent;
    for (const digits of ['0613', '0777', '24555']) expect(text).not.toContain(digits);
    // The one chosen is the one sent.
    await user.click(second);
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(((await bodyOf()) as { agreement: Record<string, unknown> }).agreement).toEqual({
      agreed_by: 'DESIGNATED_RECEIVER',
      receiver_contact_id: MENSAH,
    });
  });

  // Break caught (Batch 14's repairs, D3): names that look different to a rule of words (a nickname and its name, or a name with another spelling) taken for different people, with nothing to tell them apart.
  it('gives each receiver its last digits whenever there is more than one to choose from, whatever their names are', async () => {
    const { user } = open(
      WORK_KEYS,
      withReceivers([
        receiver({ name: 'Ko', phone: '+233245550613' }),
        receiver({ id: MENSAH, name: 'Kofi Mensah', phone: '+233245550777' }),
        receiver({ id: NAMELESS, name: 'Ama Serwaa', phone: '+233245550888' }),
      ]),
    );
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    expect(
      await screen.findByRole('radio', {
        name: 'Ko, a receiver the recipient named (number ends 613)',
      }),
    ).toBeEnabled();
    expect(radioOf('Kofi Mensah, a receiver the recipient named (number ends 777)')).toBeEnabled();
    expect(radioOf('Ama Serwaa, a receiver the recipient named (number ends 888)')).toBeEnabled();
  });

  // Decision 9 of 22 December 2026 (identical receiving contacts): the masked ending first, then more of the same number's digits where the officer is already authorised to read the contact (this form is part of the authorised record), never the
  // whole number, and never a reason to end a contact that is valid.
  it('tells two receivers of the same name and the same last digits apart by more of their digits, and never shows a number in full', async () => {
    const { user } = open(
      WORK_KEYS,
      withReceivers([
        receiver({ name: 'Kofi', phone: '+233245550613' }),
        receiver({ id: MENSAH, name: 'kofi ', phone: '+233201110613' }),
      ]),
    );
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    const first = await screen.findByRole('radio', {
      name: 'Kofi, a receiver the recipient named (number ends 50613)',
    });
    const second = radioOf('kofi, a receiver the recipient named (number ends 10613)');
    expect(first).toBeEnabled();
    expect(second).toBeEnabled();
    // Nothing says a contact is to be ended, and no number is written in full.
    expect(callForm().textContent).not.toMatch(
      /\b(end|ending|deactivate|remove)\s+(a|the|this|that|one|either|any)\b[^.]{0,30}\bcontact|end the one/i,
    );
    for (const digits of ['233245550613', '233201110613', '245550613', '201110613']) {
      expect(callForm().textContent).not.toContain(digits);
    }
    // Nothing more is asked: the digits already tell them apart, and the one chosen is the one sent, by its contact.
    await user.click(second);
    expect(screen.queryByText(SPEAKER_PROBLEM_WORDS.unchecked)).toBeNull();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).agreement).toEqual({
      agreed_by: 'DESIGNATED_RECEIVER',
      receiver_contact_id: MENSAH,
    });
  });

  // ---- The independent review of PR #158, finding 2: two receivers that read alike are chosen where their numbers are read, by the contact, never by a label or a position ----

  /** Two active receivers named Kofi whose numbers share their last six digits: nothing the form may write tells them apart. */
  const KOFIS = [
    receiver({ name: 'Kofi', phone: '+233245550613' }),
    receiver({ id: MENSAH, name: 'Kofi', phone: '+233246550613' }),
  ] as const;
  const FIRST_NUMBER = 'Select this receiver: Kofi, +233245550613';
  const SECOND_NUMBER = 'Select this receiver: Kofi, +233246550613';
  const selectButton = (name: string) => screen.getByRole('button', { name });
  const askWho = async (user: User): Promise<void> => {
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await screen.findAllByRole('radio', {
      name: 'Kofi, a receiver the recipient named (number ends 550613)',
    });
  };

  // Break caught (decision 9; the independent review of PR #158, finding 2): two receivers that nothing allowed on the form separates (the same name and the same last six digits) chosen by a label that chooses nobody, so the
  // call is sent as whichever the officer happened to click; or a check that says "I checked" without saying which.
  it('does not offer two receivers that read alike as choices by their labels, and chooses the one whose number is selected under Other contacts, by its contact', async () => {
    const { user } = open(WORK_KEYS, withReceivers(KOFIS));
    await askWho(user);
    const both = screen.getAllByRole('radio', {
      name: 'Kofi, a receiver the recipient named (number ends 550613)',
    });
    expect(both).toHaveLength(2);
    // A label two receivers share chooses nobody: neither can be chosen by it, and the form says where each is chosen. The recipient is still a choice of its own.
    for (const each of both) expect(each).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'The recipient' })).toBeEnabled();
    expect(screen.getByText(CALL_WORDS.agreed.receiversCheck)).toBeVisible();
    expect(callForm().textContent).not.toMatch(
      /\b(end|ending|deactivate|remove)\s+(a|the|this|that|one|either|any)\b[^.]{0,30}\bcontact|end the one/i,
    );
    for (const digits of ['233245550613', '233246550613', '245550613']) {
      expect(callForm().textContent).not.toContain(digits);
    }
    // Beside each number under Other contacts, an action that names the receiver it chooses.
    const first = selectButton(FIRST_NUMBER);
    const second = selectButton(SECOND_NUMBER);
    expect(first).toHaveAttribute('aria-pressed', 'false');
    expect(second).toHaveAttribute('aria-pressed', 'false');
    // The second is chosen, and the call goes as that contact's: its identifier, whatever the order of the list.
    await user.click(second);
    expect(second).toHaveAttribute('aria-pressed', 'true');
    expect(first).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getAllByText(CALL_WORDS.agreed.receiverSelected)).toHaveLength(1);
    expect(both.filter((each) => (each as HTMLInputElement).checked)).toHaveLength(1);
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).agreement).toEqual({
      agreed_by: 'DESIGNATED_RECEIVER',
      receiver_contact_id: MENSAH,
    });
  });

  // Break caught: a choice that rests on where a receiver stands in the list, so that a list read again in another order sends the other receiver.
  it('keeps the receiver chosen when the contacts are read again in the other order', async () => {
    let items: readonly unknown[] = KOFIS;
    const { user } = open(WORK_KEYS, {
      [CONTACTS]: () => contactsList(items),
      [ATTEMPT]: () => json(201, record()),
    });
    await askWho(user);
    await user.click(selectButton(FIRST_NUMBER));
    items = [...KOFIS].reverse();
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => {
      expect(selectButton(FIRST_NUMBER)).toHaveAttribute('aria-pressed', 'true');
    });
    expect(selectButton(SECOND_NUMBER)).toHaveAttribute('aria-pressed', 'false');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).agreement).toEqual({
      agreed_by: 'DESIGNATED_RECEIVER',
      receiver_contact_id: KOFI,
    });
  });

  // Break caught: a choice that cannot be made from the keyboard.
  it('chooses a receiver from the keyboard, with Enter and with the space bar', async () => {
    const { user } = open(WORK_KEYS, withReceivers(KOFIS));
    await askWho(user);
    selectButton(SECOND_NUMBER).focus();
    await user.keyboard('{Enter}');
    expect(selectButton(SECOND_NUMBER)).toHaveAttribute('aria-pressed', 'true');
    selectButton(FIRST_NUMBER).focus();
    await user.keyboard(' ');
    expect(selectButton(FIRST_NUMBER)).toHaveAttribute('aria-pressed', 'true');
    expect(selectButton(SECOND_NUMBER)).toHaveAttribute('aria-pressed', 'false');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).agreement).toMatchObject({ receiver_contact_id: KOFI });
  });

  // Break caught: the recipient lost as a choice once a receiver was chosen, or a receiver kept when the recipient is chosen again.
  it('lets the recipient be chosen again after a receiver, and sends no receiver then', async () => {
    const { user } = open(WORK_KEYS, withReceivers(KOFIS));
    await askWho(user);
    await user.click(selectButton(SECOND_NUMBER));
    await user.click(screen.getByRole('radio', { name: 'The recipient' }));
    expect(selectButton(SECOND_NUMBER)).toHaveAttribute('aria-pressed', 'false');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).agreement).toBeUndefined();
  });

  // ---- The independent review of PR #158, finding 3: a receiver who answered a call that agreed nothing is kept as who answered, never as an agreement ----

  // Break caught: a call of "No arrangement agreed" that Kofi answered recorded with nobody named (so the next officer reads it as the recipient's), or recorded as an agreement, a day or a place.
  it('names the receiver who answered a call that agreed nothing, as who answered and as nothing more', async () => {
    const { user } = open(WORK_KEYS, withReceivers([receiver({ name: 'Kofi Owusu' })]));
    await page();
    await choose(user, 'No arrangement agreed');
    const group = screen.getByRole('group', { name: 'Who answered the call?' });
    expect(within(group).getByRole('radio', { name: 'The recipient' })).toBeChecked();
    expect(screen.getByText(CALL_WORDS.agreed.answererHelp)).toBeVisible();
    await user.click(
      await within(group).findByRole('radio', {
        name: /Kofi Owusu, a receiver the recipient named/,
      }),
    );
    await user.type(noteField(), 'Kofi answered and nothing could be arranged');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    // The receiver answered; nobody agreed to anything, and no day, place or agreement goes with it.
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'reschedule',
      note: 'Kofi answered and nothing could be arranged',
      answered_by: { receiver_contact_id: KOFI },
    });
  });

  // Break caught: the recipient who answered recorded as a receiver, or a receiver kept after the officer says the recipient answered.
  it('sends nobody for a call the recipient answered, and lets the recipient be chosen again', async () => {
    const { user } = open(WORK_KEYS, withReceivers([receiver({ name: 'Kofi Owusu' })]));
    await page();
    await choose(user, 'No arrangement agreed');
    const group = screen.getByRole('group', { name: 'Who answered the call?' });
    await user.click(await within(group).findByRole('radio', { name: /Kofi Owusu/ }));
    await user.click(within(group).getByRole('radio', { name: 'The recipient' }));
    await user.type(noteField(), 'The recipient said nothing could be arranged');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'reschedule',
      note: 'The recipient said nothing could be arranged',
    });
  });

  // Break caught: a receiver chosen for one answer kept, hidden, under another (a confirmed call that names a receiver nobody agreed to), or the question asked where there is nobody to choose.
  it('asks it of this answer alone, and asks nothing where the recipient named nobody', async () => {
    const { user } = open(WORK_KEYS, withReceivers([receiver({ name: 'Kofi Owusu' })]));
    await page();
    await choose(user, 'No arrangement agreed');
    await user.click(
      await within(screen.getByRole('group', { name: 'Who answered the call?' })).findByRole(
        'radio',
        {
          name: /Kofi Owusu/,
        },
      ),
    );
    await choose(user, 'Confirmed');
    expect(screen.queryByRole('group', { name: 'Who answered the call?' })).toBeNull();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).not.toHaveProperty('answered_by');
  });

  it('draws no question of who answered where the recipient named nobody', async () => {
    const { user } = open(WORK_KEYS, withReceivers([]));
    await page();
    await choose(user, 'No arrangement agreed');
    expect(screen.queryByRole('group', { name: 'Who answered the call?' })).toBeNull();
    expect(screen.queryByText(CALL_WORDS.agreed.someoneElse)).toBeNull();
  });

  // Break caught (finding 2 for this choice): two receivers that read alike chosen by a label for who answered, or the choice that cannot be made where the numbers are read.
  it('chooses the receiver who answered by the contact, under Other contacts, where two read alike', async () => {
    const { user } = open(
      WORK_KEYS,
      withReceivers([
        receiver({ name: 'Kofi', phone: '+233245550613' }),
        receiver({ id: MENSAH, name: 'Kofi', phone: '+233246550613' }),
      ]),
    );
    await page();
    await choose(user, 'No arrangement agreed');
    const group = screen.getByRole('group', { name: 'Who answered the call?' });
    for (const each of await within(group).findAllByRole('radio', {
      name: 'Kofi, a receiver the recipient named (number ends 550613)',
    })) {
      expect(each).toBeDisabled();
    }
    await user.click(
      screen.getByRole('button', { name: 'Select this receiver: Kofi, +233246550613' }),
    );
    await user.type(noteField(), 'The second Kofi answered');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toMatchObject({
      outcome: 'reschedule',
      answered_by: { receiver_contact_id: MENSAH },
    });
    expect(await bodyOf()).not.toHaveProperty('agreement');
  });

  // Break caught: a receiver chosen and then ended (or taken off the parcel) sent as the one who spoke, or the recipient put in its place.
  it('does not send a receiver that was ended after it was chosen, and says so where the choice is made', async () => {
    let items: readonly unknown[] = KOFIS;
    const { user } = open(WORK_KEYS, {
      [CONTACTS]: () => contactsList(items),
      [ATTEMPT]: () => json(201, record()),
    });
    await askWho(user);
    await user.click(selectButton(SECOND_NUMBER));
    items = [KOFIS[0], { ...KOFIS[1], state: 'ENDED' }];
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => {
      expect(screen.getByText(CALL_FORM_WORDS.speaker)).toBeVisible();
    });
    await recordTheCall(user);
    expect(sent(ATTEMPT)).toHaveLength(0);
    // An ended receiver has no action beside its number any more.
    expect(screen.queryByRole('button', { name: SECOND_NUMBER })).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'The recipient' }));
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).agreement).toBeUndefined();
  });

  // Break caught: a receiver chosen and then the contacts failing to be read again, the choice hidden behind the failure and the call sent as that receiver's.
  it('does not send a receiver the form can no longer show when the contacts fail to be read again', async () => {
    let reads = 0;
    const { user } = open(WORK_KEYS, {
      [CONTACTS]: () => {
        reads += 1;
        return reads === 2
          ? json(500, { code: 'INTERNAL_ERROR', message: 'x', requestId: 'req-contacts' })
          : contactsList(KOFIS);
      },
      [ATTEMPT]: () => json(201, record()),
    });
    await askWho(user);
    await user.click(selectButton(FIRST_NUMBER));
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    expect(await screen.findByText(CALL_WORDS.agreed.receiversFailed)).toBeVisible();
    await recordTheCall(user);
    expect(sent(ATTEMPT)).toHaveLength(0);
    expect(await screen.findByText(SPEAKER_PROBLEM_WORDS.unread)).toBeVisible();
  });

  // Break caught: the action offered where nobody is asked who agreed (a call that did not get through, or a confirmed one), or beside a contact that cannot speak for the parcel.
  it('offers the action only while the call asks who agreed, and only beside a receiver that is still active', async () => {
    const { user } = open(
      WORK_KEYS,
      withReceivers([
        KOFIS[0],
        { ...KOFIS[1], state: 'ENDED' },
        receiver({
          id: NAMELESS,
          name: 'Efua',
          phone: '+233245550999',
          purpose: 'ALTERNATIVE_LINE',
        }),
      ]),
    );
    await page();
    // Nothing is asked yet: no receiver is chosen from here.
    expect(screen.queryByRole('button', { name: /^Select this receiver/ })).toBeNull();
    await choose(user, 'Confirmed');
    expect(screen.queryByRole('button', { name: /^Select this receiver/ })).toBeNull();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    // The one active receiver has it; an ended receiver and another line do not.
    expect(await screen.findAllByRole('button', { name: /^Select this receiver/ })).toHaveLength(1);
    expect(
      screen.queryByRole('button', { name: 'Select this receiver: Kofi, +233246550613' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: /Efua/ })).toBeNull();
  });

  it('keeps the recipient separately selectable, and sends them with no check, beside receivers that read alike', async () => {
    const { user } = open(
      WORK_KEYS,
      withReceivers([
        receiver({ name: 'Kofi', phone: '+233245550613' }),
        receiver({ id: MENSAH, name: 'Kofi', phone: '+233246550613' }),
      ]),
    );
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await screen.findAllByRole('radio', {
      name: 'Kofi, a receiver the recipient named (number ends 550613)',
    });
    expect(screen.getByRole('radio', { name: 'The recipient' })).toBeChecked();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).agreement).toBeUndefined();
  });

  it('does not ask for the check of a receiver the contacts read as one again once the other has gone from the list', async () => {
    let items: readonly unknown[] = [
      receiver({ name: 'Kofi', phone: '+233245550613' }),
      receiver({ id: MENSAH, name: 'Kofi', phone: '+233246550613' }),
    ];
    const { user } = open(WORK_KEYS, {
      [CONTACTS]: () => contactsList(items),
      [ATTEMPT]: () => json(201, record()),
    });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    expect(await screen.findByText(CALL_WORDS.agreed.receiversCheck)).toBeVisible();
    items = [
      receiver({ name: 'Kofi', phone: '+233245550613' }),
      receiver({ id: MENSAH, name: 'Kofi', phone: '+233246550613', state: 'ENDED' }),
    ];
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    const left = await screen.findByRole('radio', { name: 'Kofi, a receiver the recipient named' });
    expect(screen.queryByText(CALL_WORDS.agreed.receiversCheck)).toBeNull();
    await user.click(left);
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).agreement).toEqual({
      agreed_by: 'DESIGNATED_RECEIVER',
      receiver_contact_id: KOFI,
    });
  });

  // Break caught (Batch 14's repairs, D5): a long name pushed out of its row, or cut, so that two receivers cannot be read apart on a narrow screen.
  it('draws a long name whole and lets it wrap in its row', async () => {
    const long = `${'Nana Kwame Asamoah-Boateng '.repeat(4)}Junior`.trim();
    const { user } = open(WORK_KEYS, withReceivers([receiver({ name: long })]));
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    expect(
      await screen.findByRole('radio', { name: `${long}, a receiver the recipient named` }),
    ).toBeVisible();
    // jsdom draws no layout: the rule that lets the label wrap is the kit's stylesheet.
    const css = readFileSync(
      resolve(import.meta.dirname, '../../../../components/ui/radio/radio.css'),
      'utf8',
    );
    expect(css).toMatch(/\.ui-radio__label\s*\{[^}]*overflow-wrap:\s*anywhere/u);
    expect(css).toMatch(/grid-template-columns:\s*auto\s+minmax\(0,\s*1fr\)/u);
  });

  /** A receiver is chosen for the place, then ended elsewhere and the receivers are read again: the choice is gone from the form and its error is told. */
  async function receiverChosenThenEnded() {
    let items: readonly unknown[] = [receiver()];
    const { user } = open(WORK_KEYS, {
      [CONTACTS]: () => contactsList(items),
      [ATTEMPT]: () => json(201, record()),
    });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.click(await screen.findByRole('radio', { name: KOFI_NAME }));
    items = [receiver({ state: 'ENDED' })];
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    expect(await screen.findByText(CALL_FORM_WORDS.speaker)).toBeVisible();
    return { user };
  }

  // Break caught (Batch 14's repairs, D4): the receiver that was chosen and then removed, still held after the call was turned to one that agrees nothing, so that it stopped a call that had nothing to do with it.
  it('is not stopped by a receiver that was chosen and removed when the call becomes one that was not reached', async () => {
    const { user } = await receiverChosenThenEnded();
    await choose(user, 'Not reached');
    expect(screen.queryByText(CALL_FORM_WORDS.speaker)).toBeNull();
    await user.selectOptions(
      await screen.findByLabelText(/Why it did not get through/),
      'NO_ANSWER',
    );
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'unreachable',
      reason_code: 'NO_ANSWER',
    });
  });

  it('is not stopped by a receiver that was chosen and removed when the call becomes one where no arrangement was agreed', async () => {
    const { user } = await receiverChosenThenEnded();
    await choose(user, 'No arrangement agreed');
    await user.type(noteField(), 'The recipient leaves the office at two.');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'reschedule',
      note: 'The recipient leaves the office at two.',
    });
  });

  it('is not stopped by a receiver that was chosen and removed when the call becomes a confirmed one, and sends no agreement of anyone', async () => {
    const { user } = await receiverChosenThenEnded();
    await choose(user, 'Confirmed');
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({ contact_version: VERSION_A, outcome: 'confirmed' });
  });

  // Break caught (Batch 14's repairs, D4): a receiver chosen for one answer carried into another, so that who spoke for a place was taken to have spoken for what came after the answer changed.
  it('does not carry a receiver chosen for a place into a call that agrees nothing, and asks again when the place comes back', async () => {
    const { user } = open(WORK_KEYS, withReceivers([receiver()]));
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.click(await screen.findByRole('radio', { name: KOFI_NAME }));
    await choose(user, 'Confirmed');
    expect(speakerGroup()).toBeNull();
    await choose(user, 'Gave another address');
    // Nobody is chosen for the new answer but the recipient, whom the form says plainly it is; the receiver is chosen again by the officer.
    expect(screen.getByRole('radio', { name: 'The recipient' })).toBeChecked();
    expect(radioOf(KOFI_NAME)).not.toBeChecked();
  });

  // Break caught (Batch 14's repairs, D4): a receiver gone from the parcel, with the call turned into one that sends nobody's agreement, still sent as the recipient's agreement for a place the receiver gave.
  it('never sends the recipient in the place of a receiver that was removed, and puts the focus where it is corrected', async () => {
    const { user } = await receiverChosenThenEnded();
    // Nobody is chosen: the recipient is not ticked for the officer.
    expect(screen.getByRole('radio', { name: 'The recipient' })).not.toBeChecked();
    await tickRoute(user);
    await recordTheCall(user);
    expect(sent(ATTEMPT)).toHaveLength(0);
    // The error is told where the choice is made, and the focus goes to that group and not to the button that was pressed.
    const group = screen.getByRole('group', { name: /Who agreed to the place\?/ });
    expect(within(group).getByRole('radio', { name: 'The recipient' })).toHaveFocus();
    await user.click(within(group).getByRole('radio', { name: 'The recipient' }));
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
  });

  // Break caught (Batch 14's repairs, D4): a receiver chosen and then the receivers failing to be read again, the choice hidden behind the failure and the call sent as that receiver's without the officer seeing who.
  it('does not send a receiver the form can no longer show: the failed read is told where the choice is made, the focus goes to reading again, and the call goes once they are read', async () => {
    let reads = 0;
    const { user } = open(WORK_KEYS, {
      [CONTACTS]: () => {
        reads += 1;
        return reads === 2
          ? json(500, { code: 'INTERNAL_ERROR', message: 'x', requestId: 'req-contacts' })
          : contactsList([receiver()]);
      },
      [ATTEMPT]: () => json(201, record()),
    });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.click(await screen.findByRole('radio', { name: KOFI_NAME }));
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    expect(await screen.findByText(CALL_WORDS.agreed.receiversFailed)).toBeVisible();
    await recordTheCall(user);
    expect(sent(ATTEMPT)).toHaveLength(0);
    expect(await screen.findByText(SPEAKER_PROBLEM_WORDS.unread)).toBeVisible();
    const again = within(callForm()).getByRole('button', { name: CALL_WORDS.agreed.tryAgain });
    expect(again).toHaveFocus();
    // Read again, the receivers are back with the choice as it was, and the call goes as that receiver's.
    await user.click(again);
    expect(await screen.findByRole('radio', { name: KOFI_NAME })).toBeChecked();
    expect(screen.queryByText(SPEAKER_PROBLEM_WORDS.unread)).toBeNull();
    await recordTheCall(user);
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect((await bodyOf()).agreement).toEqual({
      agreed_by: 'DESIGNATED_RECEIVER',
      receiver_contact_id: KOFI,
    });
  });

  // D5 (Batch 14's repairs): the receiver who spoke is part of the call as it was sent, so a lost answer sends it again unchanged and under the same key, and nothing can be changed while the answer is in doubt.
  it('sends the receiver who spoke again, unchanged and under the same key, when the answer of the call was lost', async () => {
    let calls = 0;
    const { user } = open(WORK_KEYS, {
      [CONTACTS]: () => contactsList([receiver()]),
      [ATTEMPT]: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(json(201, record()));
      },
    });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.click(await screen.findByRole('radio', { name: KOFI_NAME }));
    await recordTheCall(user);
    await alertSaying(/We could not confirm whether this was done/);
    expect(radioOf(KOFI_NAME)).toBeChecked();
    expect(radioOf(KOFI_NAME)).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(2);
    });
    expect(await bodyOf(ATTEMPT, 1)).toEqual(await bodyOf(ATTEMPT, 0));
    expect((await bodyOf(ATTEMPT, 1)).agreement).toEqual({
      agreed_by: 'DESIGNATED_RECEIVER',
      receiver_contact_id: KOFI,
    });
    expect(sent(ATTEMPT)[1]?.headers.get('Idempotency-Key')).toBe(
      sent(ATTEMPT)[0]?.headers.get('Idempotency-Key'),
    );
  });

  // D5 (Batch 14's repairs): a read that finds the details moved under a call keeps the receiver chosen and the place typed, says what changed, and sends the call only about the details it began with.
  it('keeps the receiver chosen and the place typed when the details change under the call, and records it about the details it began with', async () => {
    let now: 'A' | 'B' = 'A';
    const { user } = open(WORK_KEYS, {
      [RECORD]: () => json(200, now === 'A' ? record() : movedRecord()),
      [CONTACTS]: () => contactsList([receiver()]),
      [ATTEMPT]: () => refusal(409, 'STATE_CONFLICT', { rule: 'contact_superseded' }),
    });
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.click(await screen.findByRole('radio', { name: KOFI_NAME }));
    now = 'B';
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await screen.findByText(`The number was ${NUMBER_A} and is now ${NUMBER_B}.`);
    expect(radioOf(KOFI_NAME)).toBeChecked();
    expect(addressField()).toHaveValue('Office Tower, fourth floor');
    await user.click(screen.getByRole('button', { name: EARLIER }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Office Tower, fourth floor' },
      agreement: { agreed_by: 'DESIGNATED_RECEIVER', receiver_contact_id: KOFI },
    });
  });

  // Break caught (Batch 14's repairs, D4): a tick or a figure kept when the speaker moved from one receiver to another, so that what the first was heard to say was taken for what the second said.
  it('takes the tick away whenever the speaker changes, from a receiver to another as well', async () => {
    const { user } = open(
      WORK_KEYS,
      withReceivers([
        receiver({ name: 'Kofi Boateng' }),
        receiver({ id: MENSAH, name: 'Esi Owusu', phone: '+233245550777' }),
      ]),
    );
    await page();
    await choose(user, 'Gave another address');
    await user.type(addressField(), 'Office Tower, fourth floor');
    await user.click(await screen.findByRole('radio', { name: /^Kofi Boateng, a receiver/ }));
    await tickRoute(user);
    expect(routeTick()).toBeChecked();
    await user.click(screen.getByRole('radio', { name: /^Esi Owusu, a receiver/ }));
    expect(routeTick()).not.toBeChecked();
    expect(screen.getByText(CALL_WORDS.review.routeRemoved)).toBeVisible();
  });
});

/**
 * **The one call a held parcel takes while a change waits for the recipient's agreement** (SLICE-002, Batch 14's repairs, C2). The record says so (`agreement_follow_up`, the member of the real record the API
 * captured in `record-agreement-follow-up`, set on the builder's held record: SYNTHETIC record, REAL member); the page draws the one act and no form, sends exactly the body the follow-up is, and tells every
 * other outcome in the server's words.
 */
describe('a change waits for the recipient’s agreement on a held parcel', () => {
  const FOLLOW_UP = (
    JSON.parse(
      readFileSync(
        resolve(
          import.meta.dirname,
          '../../../../../test/fixtures/confirmation/record-agreement-follow-up.json',
        ),
        'utf8',
      ),
    ) as { agreement_follow_up: Record<string, unknown> }
  ).agreement_follow_up;
  const W = CALL_WORDS.agreementFollowUp;
  const waiting = (more: Record<string, unknown> = {}) =>
    recordHeldForOps({ agreement_follow_up: { ...FOLLOW_UP, ...more } });
  const answered = () => json(201, recordHeldForOps());

  it('draws the one act with the amount, the place and the day the API gave, and no form', async () => {
    open(WORK_KEYS, {}, waiting());
    await page();
    expect(await screen.findByText(W.title)).toBeVisible();
    expect(
      screen.getByText(/The recipient is to agree to pay GHS 80\.00 for the delivery to/),
    ).toBeVisible();
    expect(screen.getByText(/Kasoa Junction, filling station/)).toBeVisible();
    expect(screen.getByRole('button', { name: W.act('GHS 80.00') })).toBeVisible();
    // Nothing of the call form is drawn: no outcome to choose, no amount to type, no place to change.
    expect(screen.queryByRole('radiogroup', { name: /How did the call go/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record the call' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /amount the recipient was told/i })).toBeNull();
    expect(screen.getByText(CALL_WORDS.held.awaitsOffice)).toBeVisible();
  });

  it('sends exactly the follow-up of a place: the version, an address correction at that place and the recipient’s agreement to that amount, under one key', async () => {
    const { user } = open(WORK_KEYS, { [ATTEMPT]: answered }, waiting());
    await page();
    await user.click(await screen.findByRole('button', { name: W.act('GHS 80.00') }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Kasoa Junction, filling station' },
      agreement: { agreed_by: 'RECIPIENT', amount_due_minor: 8000 },
    });
    expect(sent(ATTEMPT)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
    // The agreement stands now: the record no longer tells a follow-up, and says the call is recorded.
    expect(await screen.findByText(/The call is recorded/)).toBeVisible();
    expect(screen.queryByRole('button', { name: W.act('GHS 80.00') })).toBeNull();
  });

  it('sends a reschedule to the day when the change moves the day, and no place', async () => {
    const { user } = open(
      WORK_KEYS,
      { [ATTEMPT]: answered },
      waiting({ moves_day: true, service_date: '2026-12-28' }),
    );
    await page();
    await user.click(await screen.findByRole('button', { name: W.act('GHS 80.00') }));
    await waitFor(() => {
      expect(sent(ATTEMPT)).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      contact_version: VERSION_A,
      outcome: 'reschedule',
      requested_date: '2026-12-28',
      agreement: { agreed_by: 'RECIPIENT', amount_due_minor: 8000 },
    });
  });

  // Break caught: a refusal of the server told in the page's words, or the record left as the page read it: the officer is told what the server said (the parcel is not as the page read it) and reads the record again.
  it('tells a refusal in the server’s words and offers to read the record again', async () => {
    const { user } = open(
      WORK_KEYS,
      { [ATTEMPT]: () => refusal(409, 'STATE_CONFLICT', { rule: 'awaits_ops' }) },
      waiting(),
    );
    await page();
    await user.click(await screen.findByRole('button', { name: W.act('GHS 80.00') }));
    await alertSaying(/./);
    expect(sent(ATTEMPT)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Read the record again' })).toBeVisible();
  });

  it('draws nothing of it for a session that may not call: it reads the record only', async () => {
    open(['dispatch.read'], {}, waiting());
    await page();
    expect(screen.queryByText(W.title)).toBeNull();
    expect(screen.queryByRole('button', { name: W.act('GHS 80.00') })).toBeNull();
  });
});
