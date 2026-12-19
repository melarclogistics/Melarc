import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  ORDER_A,
  SENDER_KEYS,
  VERSION_A,
  VERSION_B,
  WORK_KEYS,
  confirmationApi,
  contactsList,
  exception,
  fullCard,
  location,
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
    await user.type(amountField(), '35.00');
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
    await user.type(amountField(), '35');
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
    await user.type(amountField(), '35');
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
    await user.type(amountField(), '35.5');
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
    await user.type(amountField(), '35');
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
