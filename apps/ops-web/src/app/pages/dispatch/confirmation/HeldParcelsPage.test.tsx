import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import {
  ORDER_A,
  ORDER_B,
  ORDER_C,
  WORK_KEYS,
  confirmationApi,
  extensionOffer,
  heldPage,
  heldParcel,
} from '../../../../test-support/confirmation-fixture';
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
import { capturedHeld } from '../../../../test-support/held-parcel-capture';
import { renderApp } from '../../../../test-support/render-app';
import { refusal } from '../../../../test-support/staff-api';

/**
 * `/held-parcels` (R3) and `/escalations` (R4): `listHeldParcels`, the parcels held for a reason, each under one heading, and the ones waiting for a senior decision. **A held parcel is shown held**, with what holds
 * it and what is next; what no screen does yet is said and has no button (a physical hold's release, a denied order's disposition, the start of a return); **neither an extension nor a fresh call clears a
 * standing refusal or an unresolved dispute**, and the page never says one does (an extension is more time, and is the server's to offer: a physical hold and an order denied have none); the reason a parcel is for a senior decision is the review's own, and a confirmed dispute is not a contact escalation.
 */
const LIST = 'GET /held-parcels';
const FOLLOW_UP = (id: string) => `POST /orders/${id}/hold-follow-up`;
const EXTENSION = (id: string) => `POST /orders/${id}/hold-extension`;
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  path: string,
  handler: Handler = () => heldPage([heldParcel()]),
  keys: readonly string[] = WORK_KEYS,
  handlers: Record<string, Handler> = {},
) {
  api = installFakeApi(confirmationApi(keys, { [LIST]: handler, ...handlers }));
  return renderApp(path);
}

const asked = () =>
  api.requests.filter((request) => new URL(request.url).pathname === '/api/v1/held-parcels');
const queryOf = (index = -1) => new URL(asked().at(index)?.url ?? 'http://x/').searchParams;
const table = async (name = 'Held parcels'): Promise<HTMLElement> => {
  const found = await screen.findByRole('table', { name });
  await waitFor(() => {
    expect(found).not.toHaveAttribute('aria-busy', 'true');
  });
  return found;
};
const alertSaying = async (text: string | RegExp): Promise<void> => {
  await waitFor(() => {
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });
};
const sent = (route: string) =>
  api.requests.filter(
    (request) =>
      `${request.method} ${new URL(request.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );

async function openRow(
  user: UserEvent,
  code = 'ACC-OR-7KQ2MZ',
  name = 'Ama Mensah',
  table_ = 'Held parcels',
) {
  await table(table_);
  await user.click(screen.getByRole('button', { name: `Open ${code}, ${name}` }));
  const region = await screen.findByRole('region', { name: `Details of ${code}` });
  await waitFor(() => {
    expect(region).toBeVisible();
  });
  return within(region);
}

describe('the held parcels', () => {
  it('lists each parcel under its heading, with its age, what is next and where it is, and a heading narrows the list on the server', async () => {
    const { user } = open('/held-parcels?heading=PHYSICAL', () =>
      heldPage([
        heldParcel({
          category: 'PHYSICAL',
          next_step: 'RESOLVE_PHYSICAL_HOLD',
          custody: 'UNDER_REPORT',
        }),
      ]),
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Held parcels' })).toBeVisible();
    const rows = within(await table());
    expect(rows.getByText('Physical hold')).toBeVisible();
    expect(rows.getByText('Resolve the physical hold')).toBeVisible();
    expect(rows.getByText('4 days')).toBeVisible();
    expect(rows.getByText('Under a report')).toBeVisible();
    expect(queryOf().get('category')).toBe('PHYSICAL');
    await user.click(screen.getByRole('button', { name: /Filter/ }));
    await user.selectOptions(await screen.findByLabelText('Heading'), 'REFUSAL');
    await waitFor(() => {
      expect(queryOf().get('category')).toBe('REFUSAL');
    });
  });

  // Break caught: a physical hold with a release button, a denied order with a way to close it, an extension offered where the server says there is none, or a refusal that loses its own words or its extension.
  it('says what no screen does yet instead of offering it, offers no extension where the server refuses one, and offers it for a refusal as more time that lifts nothing', async () => {
    const none = {
      review_on_if_granted: null,
      delivery_window_ends_on: null,
      delivery_date_limit_if_granted: null,
    };
    const { user } = open('/held-parcels', () =>
      heldPage([
        heldParcel({
          category: 'PHYSICAL',
          next_step: 'RESOLVE_PHYSICAL_HOLD',
          custody: 'UNDER_REPORT',
          extension_offer: extensionOffer({
            can_grant: false,
            blocked_by: 'extension_physical_hold',
            ...none,
          }),
        }),
        heldParcel({
          order_id: ORDER_B,
          order_code: 'ACC-OR-9XM4TQ',
          recipient_name: 'Kofi Boateng',
          category: 'DISPUTE',
          issue: 'ORDER_DENIED',
          next_step: 'RESOLVE_DISPUTE',
          extension_offer: extensionOffer({
            can_grant: false,
            blocked_by: 'extension_order_denied',
            ...none,
          }),
        }),
        heldParcel({
          order_id: ORDER_C,
          order_code: 'ACC-OR-3JT8WR',
          recipient_name: 'Esi Owusu',
          category: 'REFUSAL',
          issue: 'REFUSAL',
          confirmation_state: 'REFUSED',
        }),
      ]),
    );
    let panel = await openRow(user);
    expect(panel.getByText(/This hold can’t be closed here yet/)).toBeVisible();
    expect(panel.queryByRole('button', { name: /release|close/i })).toBeNull();
    expect(panel.queryByRole('button', { name: 'Grant the one extension' })).toBeNull();
    expect(
      panel.getByText(/the parcel is missing, damaged or under a physical investigation/),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Close the panel' }));
    panel = await openRow(user, 'ACC-OR-9XM4TQ', 'Kofi Boateng');
    expect(
      panel.getByText(/This order was denied. It stays held until an authorised decision is made/),
    ).toBeVisible();
    expect(panel.queryByRole('button', { name: 'Grant the one extension' })).toBeNull();
    expect(panel.getByText(/the recipient denied this order/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Close the panel' }));
    panel = await openRow(user, 'ACC-OR-3JT8WR', 'Esi Owusu');
    expect(
      panel.getByText(
        /It is lifted only by the recipient’s agreement and the sender’s confirmation/,
      ),
    ).toBeVisible();
    // The server offers the refusal more time; the panel says it lifts nothing of the refusal.
    expect(panel.getByRole('button', { name: 'Grant the one extension' })).toBeVisible();
    expect(panel.getByText(/It gives more time and does not lift the refusal\./)).toBeVisible();
    expect(panel.getByRole('link', { name: 'Open the call' })).toHaveAttribute(
      'href',
      `/pre-dispatch-confirmation/${ORDER_C}`,
    );
  });

  // Break caught: a follow-up sent without its key or with the read's key, or lost when the answer was.
  it('records a follow-up under a key and says it is recorded', async () => {
    const { user } = open('/held-parcels', undefined, WORK_KEYS, {
      [FOLLOW_UP(ORDER_A)]: () =>
        json(201, { id: ORDER_B, order_id: ORDER_A, purpose: 'FOLLOW_UP', follow_up_date: null }),
    });
    const panel = await openRow(user);
    await user.click(panel.getByRole('button', { name: 'Record a follow-up' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Record a follow-up for ACC-OR-7KQ2MZ?',
    });
    await user.click(within(dialog).getByRole('button', { name: 'Record the follow-up' }));
    expect(await within(dialog).findByText('Choose what this is.')).toBeVisible();
    expect(sent(FOLLOW_UP(ORDER_A))).toHaveLength(0);
    await user.selectOptions(within(dialog).getByLabelText(/What it is/), 'DISPATCH_REVIEW');
    await user.type(
      within(dialog).getByRole('textbox', { name: /Note/ }),
      'Ask the shop on Monday',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Record the follow-up' }));
    await waitFor(() => {
      expect(sent(FOLLOW_UP(ORDER_A))).toHaveLength(1);
    });
    expect(await sent(FOLLOW_UP(ORDER_A))[0]?.clone().json()).toEqual({
      purpose: 'DISPATCH_REVIEW',
      note: 'Ask the shop on Monday',
    });
    expect(sent(FOLLOW_UP(ORDER_A))[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
    expect(await screen.findByText('The follow-up is recorded.')).toBeVisible();
  });

  it('offers the one extension where the server says this reader can grant it, tells what it would change, and says what it did', async () => {
    let grants = 0;
    const { user } = open(
      '/held-parcels',
      () =>
        grants === 0
          ? heldPage([heldParcel()])
          : heldPage([
              heldParcel({
                extension_expires_on: '2027-01-05',
                extension_date_limit: '2027-01-02',
                review_on: '2027-01-05',
                extension_offer: extensionOffer({
                  can_grant: false,
                  blocked_by: 'extension_used',
                  review_on_if_granted: null,
                  delivery_window_ends_on: null,
                  delivery_date_limit_if_granted: null,
                }),
              }),
            ]),
      WORK_KEYS,
      {
        [EXTENSION(ORDER_A)]: () => {
          grants += 1;
          return json(201, {
            order_id: ORDER_A,
            expires_on: '2027-01-05',
            original_deadline: '2026-12-29',
            late_approval: false,
            delivery_date_limit: '2027-01-02',
          });
        },
      },
    );
    const panel = await openRow(user);
    // What the panel says before the grant: it is on offer, and what it would move.
    expect(
      panel.getByText(
        /You can grant it once, with the sender’s agreement\. If it is granted, the hold goes before a senior officer on 2027-01-05, not 2026-12-29\. A new delivery day can then be agreed up to 2027-01-02, not 2026-12-31\./,
      ),
    ).toBeVisible();
    await user.click(panel.getByRole('button', { name: 'Grant the one extension' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Grant the one extension to ACC-OR-7KQ2MZ?',
    });
    expect(
      within(dialog).getByText(/It does not lift a refusal or settle a dispute/),
    ).toBeVisible();
    expect(
      within(dialog).getByText(/the hold goes before a senior officer on 2027-01-05/),
    ).toBeVisible();
    await user.type(within(dialog).getByRole('textbox', { name: /Why more time/ }), 'Travelling');
    await user.type(
      within(dialog).getByRole('textbox', { name: /What the sender agreed/ }),
      'The shop agreed',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Grant the extension' }));
    await waitFor(() => {
      expect(sent(EXTENSION(ORDER_A))).toHaveLength(1);
    });
    expect(await sent(EXTENSION(ORDER_A))[0]?.clone().json()).toEqual({
      reason: 'Travelling',
      vendor_agreement: 'The shop agreed',
    });
    expect(sent(EXTENSION(ORDER_A))[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
    // The result is told with the day it moved to, and the list is read again: the parcel now shows the running extension and offers no second.
    expect(
      await screen.findByText(
        'The extension is granted. The hold now goes before a senior officer on 2027-01-05.',
      ),
    ).toBeVisible();
    await waitFor(() => {
      expect(asked().length).toBeGreaterThan(1);
    });
    // The panel closes with the act; opened again it shows the running extension.
    const after = await openRow(user);
    expect(after.getByText('Extended until')).toBeVisible();
    expect(after.queryByRole('button', { name: 'Grant the one extension' })).toBeNull();
  });

  it('offers no act to an officer who may only read, and still shows the parcel held', async () => {
    const { user } = open('/held-parcels', undefined, ['dispatch.read']);
    const panel = await openRow(user);
    expect(panel.queryByRole('button', { name: 'Record a follow-up' })).toBeNull();
    expect(panel.queryByRole('button', { name: 'Grant the one extension' })).toBeNull();
    expect(panel.getByText('Call the recipient again')).toBeVisible();
  });
});

/**
 * The one extension is offered by the server (Batch 13, A2 of the second audit). **Built from what the API sent** (\`test/fixtures/held-parcels\`, captured by the database test that also asks the grant): the parcel
 * of a first grant carries no date limit and no running extension, which the old screen read as "nothing to offer", and a parcel whose extension ran out carries a date limit and no running extension, which it read as
 * "offer it". Neither a date nor the work key decides: the offer does.
 */
describe('a parcel held for arrangement (Batch 13, A1)', () => {
  // Break caught: the latest call, a call that rang and was not answered, worded as the reason the parcel is held, so that "the recipient could name no arrangement" is lost from the screen.
  it('says why the parcel is held and its latest call as two lines of their own, and a held parcel with no call says only why', async () => {
    const { user } = open('/held-parcels', () =>
      heldPage([
        heldParcel({
          category: 'ARRANGEMENT',
          confirmation_state: 'DETAILS_CORRECTION_REQUIRED',
          contact_owner: 'OPS',
          next_step: 'DECIDE_ARRANGEMENT',
          last_reason: 'NOT_REACHABLE',
        }),
        heldParcel({
          order_id: ORDER_B,
          order_code: 'ACC-OR-8LR3NA',
          recipient_name: 'Kofi Boateng',
          category: 'ARRANGEMENT',
          confirmation_state: 'DETAILS_CORRECTION_REQUIRED',
          contact_owner: 'OPS',
          next_step: 'DECIDE_ARRANGEMENT',
          last_reason: null,
        }),
      ]),
    );
    const panel = await openRow(user);
    expect(panel.getByText('Arrangement to decide')).toBeVisible();
    expect(panel.getByText('Why it is held')).toBeVisible();
    expect(
      panel.getByText('The recipient was reached and no arrangement was agreed.'),
    ).toBeVisible();
    expect(panel.getByText('Latest call')).toBeVisible();
    expect(panel.getByText('Not reachable')).toBeVisible();
    expect(panel.getByText('Decide the arrangement')).toBeVisible();
    // The reason is not the latest call: nothing says the parcel is held because nobody answered.
    expect(panel.queryByText(/held because/i)).toBeNull();

    const other = await openRow(user, 'ACC-OR-8LR3NA', 'Kofi Boateng');
    expect(
      other.getByText('The recipient was reached and no arrangement was agreed.'),
    ).toBeVisible();
    expect(other.queryByText('Latest call')).toBeNull();
  });

  // Break caught (Batch 14, 03): a wrong number told as a missed call, so that an officer rings it again; a stranger who answered told as if the recipient had said something.
  it('tells a wrong number as one that needs correcting, and someone else who answered as agreeing to nothing, with the hold as it was', async () => {
    const { user } = open('/held-parcels', () =>
      heldPage([
        heldParcel({
          order_id: ORDER_A,
          order_code: 'ACC-OR-7KQ2MZ',
          recipient_name: 'Ama Mensah',
          category: 'ARRANGEMENT',
          confirmation_state: 'DETAILS_CORRECTION_REQUIRED',
          contact_owner: 'OPS',
          next_step: 'DECIDE_ARRANGEMENT',
          last_reason: 'NUMBER_INCORRECT',
        }),
        heldParcel({
          order_id: ORDER_B,
          order_code: 'ACC-OR-8LR3NA',
          recipient_name: 'Kofi Boateng',
          category: 'ARRANGEMENT',
          confirmation_state: 'DETAILS_CORRECTION_REQUIRED',
          contact_owner: 'OPS',
          next_step: 'DECIDE_ARRANGEMENT',
          last_reason: 'THIRD_PARTY_ANSWERED',
        }),
      ]),
    );
    const wrong = await openRow(user);
    expect(
      wrong.getByText('Number incorrect. It needs correcting before another call'),
    ).toBeVisible();
    expect(
      wrong.getByText('The recipient was reached and no arrangement was agreed.'),
    ).toBeVisible();
    expect(wrong.getByText('Decide the arrangement')).toBeVisible();
    const other = await openRow(user, 'ACC-OR-8LR3NA', 'Kofi Boateng');
    expect(other.getByText('Someone else answered and agreed to nothing')).toBeVisible();
    expect(other.getByText('Decide the arrangement')).toBeVisible();
  });
});

describe('the one extension is the server’s to offer', () => {
  const CAPTURED_CODE = (name: string): string => String(capturedHeld(name).order_code);
  const CAPTURED_NAME = (name: string): string => String(capturedHeld(name).recipient_name);
  const openCaptured = (name: string, keys: readonly string[] = WORK_KEYS) => {
    const view = open('/held-parcels', () => heldPage([capturedHeld(name)]), keys);
    return {
      ...view,
      panel: () => openRow(view.user, CAPTURED_CODE(name), CAPTURED_NAME(name)),
    };
  };

  // Break caught: the action hidden for want of a date limit that only a first grant gives (the real answer carries neither date).
  it('offers a first grant from the real answer, which carries no date limit and no running extension', async () => {
    const real = capturedHeld('held-first-grant.senior');
    expect(real).toMatchObject({ extension_expires_on: null, extension_date_limit: null });
    const { panel } = openCaptured('held-first-grant.senior');
    const shown = await panel();
    expect(shown.getByRole('button', { name: 'Grant the one extension' })).toBeVisible();
    expect(shown.getByText(/You can grant it once, with the sender’s agreement\./)).toBeVisible();
  });

  // Break caught: an ordinary officer offered an act the server refuses, or told nothing of who can do it.
  it('tells an officer who is not senior who can grant it, with what it would change, and offers no button', async () => {
    const { panel } = openCaptured('held-first-grant.officer');
    const shown = await panel();
    expect(shown.queryByRole('button', { name: 'Grant the one extension' })).toBeNull();
    expect(
      shown.getByText(
        /Only a senior officer can grant it\. If it is granted, the hold goes before a senior officer on /,
      ),
    ).toBeVisible();
    // The other acts are still the officer's.
    expect(shown.getByRole('button', { name: 'Record a follow-up' })).toBeVisible();
  });

  // Break caught: an extension that ran out offered again because its date limit is still on the parcel.
  it('offers no second extension where the first has run out, though its date limit is still on the parcel', async () => {
    const real = capturedHeld('held-extension-returned.senior');
    expect(real.extension_expires_on).toBeNull();
    expect(real.extension_date_limit).not.toBeNull();
    const { panel } = openCaptured('held-extension-returned.senior');
    const shown = await panel();
    expect(shown.queryByRole('button', { name: 'Grant the one extension' })).toBeNull();
    expect(
      shown.getByText(/It has been used: a parcel has one extension, and there is no second\./),
    ).toBeVisible();
  });

  // Break caught: a running extension offered again, or its day not told.
  it('tells a running extension by its day and offers no second', async () => {
    const { panel } = openCaptured('held-extension-running.senior');
    const shown = await panel();
    expect(shown.getByText('Extended until')).toBeVisible();
    expect(shown.queryByRole('button', { name: 'Grant the one extension' })).toBeNull();
  });

  // Break caught: the screen's own restriction back, so that a refusal or a disputed fee the server offers more time for is withheld, or the words of what the extension leaves as it is lost. Built from the real reads
  // of both parcels (`held-refusal.senior`, `held-fee.senior`: the server offers the grant, and the extension lifts neither).
  it.each<[string, RegExp]>([
    ['held-refusal.senior', /It gives more time and does not lift the refusal\./],
    ['held-fee.senior', /It gives more time and does not settle the disputed fee\./],
  ])(
    'offers it for a refusal and for a disputed fee as the server does, and says it lifts nothing (%s)',
    async (name, leaves) => {
      const real = capturedHeld(name);
      expect(real).toMatchObject({ extension_offer: { can_grant: true, blocked_by: null } });
      const { panel } = openCaptured(name);
      const shown = await panel();
      expect(shown.getByRole('button', { name: 'Grant the one extension' })).toBeVisible();
      expect(shown.getByText(leaves)).toBeVisible();
    },
  );

  // Break caught (the owner's decision 3 of 22 December 2026; Batch 14, 04 before it): a physical hold or an order denied offered the extension, or an order denied withheld under the dispute and offered once the
  // fourteenth day's review had placed it with Senior Ops. Built from the real reads of the parcels (`held-physical.senior`, `held-denied.senior`, `held-denied-reviewed.senior`: the server refuses each, in its own
  // rule, and the screen says so in the server's words and has no rule of its own).
  it.each<[string, string, RegExp]>([
    [
      'held-physical.senior',
      'extension_physical_hold',
      /the parcel is missing, damaged or under a physical investigation/,
    ],
    ['held-denied.senior', 'extension_order_denied', /the recipient denied this order/],
    ['held-denied-reviewed.senior', 'extension_order_denied', /the recipient denied this order/],
  ])(
    'offers none for a physical hold or an order denied, under the dispute or after the review, and says why in the server’s words (%s)',
    async (name, rule, why) => {
      const real = capturedHeld(name);
      expect(real).toMatchObject({ extension_offer: { can_grant: false, blocked_by: rule } });
      const { panel } = openCaptured(name);
      const shown = await panel();
      expect(shown.queryByRole('button', { name: 'Grant the one extension' })).toBeNull();
      expect(shown.getByText(why)).toBeVisible();
      // The other acts are still the officer's.
      expect(shown.getByRole('button', { name: 'Record a follow-up' })).toBeVisible();
    },
  );

  // Break caught: the denial told without the reason it has no extension, or the reason without the denial, once the parcel is with Senior Ops.
  it('tells an order denied and the reason it has no extension together, after the review as before it', async () => {
    const { panel } = openCaptured('held-denied-reviewed.senior');
    const shown = await panel();
    expect(
      shown.getByText(
        'This order was denied. It stays held until an authorised decision is made: it is not closed here yet.',
      ),
    ).toBeVisible();
    expect(shown.getByText(/the recipient denied this order/)).toBeVisible();
  });

  // Break caught: a stale offer granted anyway, or a refusal worded as a failure of the page.
  it('tells the refusal of a grant the server no longer accepts, sends it once and keeps the parcel as it is', async () => {
    const { user } = open('/held-parcels', () => heldPage([heldParcel()]), WORK_KEYS, {
      [EXTENSION(ORDER_A)]: () =>
        json(409, {
          code: 'STATE_CONFLICT',
          message: 'Diagnostic text that must never reach a screen.',
          requestId: 'req-extension-used',
          details: { rule: 'extension_used' },
        }),
    });
    const panel = await openRow(user);
    await user.click(panel.getByRole('button', { name: 'Grant the one extension' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Grant the one extension to ACC-OR-7KQ2MZ?',
    });
    await user.type(within(dialog).getByRole('textbox', { name: /Why more time/ }), 'Travelling');
    await user.type(
      within(dialog).getByRole('textbox', { name: /What the sender agreed/ }),
      'Agreed',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Grant the extension' }));
    await waitFor(() => {
      expect(sent(EXTENSION(ORDER_A))).toHaveLength(1);
    });
    expect(within(dialog).queryByText(DIAGNOSTIC)).toBeNull();
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
    expect(sent(EXTENSION(ORDER_A))).toHaveLength(1);
  });
});

describe('the senior decisions', () => {
  // Break caught: one reason ("not reached for 14 days") said for every parcel, a confirmed dispute told as a contact escalation, or a button that starts a return.
  it('says the reason each parcel is here, tells a confirmed dispute apart, and has no way to start a return', async () => {
    const { user } = open('/escalations', () =>
      heldPage([
        heldParcel({
          category: 'ESCALATED',
          confirmation_state: 'ESCALATED',
          senior_review: {
            reason_code: 'RECIPIENT_NO_DATE',
            opened_at: '2026-12-18T09:00:00.000Z',
          },
        }),
        heldParcel({
          order_id: ORDER_B,
          order_code: 'ACC-OR-9XM4TQ',
          recipient_name: 'Kofi Boateng',
          category: 'ESCALATED',
          confirmation_state: 'CONFIRMED',
          issue: 'FEE_DISPUTED',
          age_days: 14,
          senior_review: {
            reason_code: 'HOLD_REVIEW_14_DAYS',
            opened_at: '2026-12-18T09:00:00.000Z',
          },
          next_step: 'RESOLVE_DISPUTE',
        }),
      ]),
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Senior decisions' }),
    ).toBeVisible();
    expect(queryOf().get('category')).toBe('ESCALATED');
    const rows = within(await table('Parcels waiting for a senior decision'));
    expect(rows.getByText('The recipient has not given a day')).toBeVisible();
    expect(rows.getByText('The hold reached its 14-day review')).toBeVisible();
    expect(screen.getByText(/There is no button here that starts a return yet/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /return/i })).toBeNull();
    const panel = await openRow(
      user,
      'ACC-OR-9XM4TQ',
      'Kofi Boateng',
      'Parcels waiting for a senior decision',
    );
    expect(
      panel.getByText(
        /The recipient has confirmed, but the fee is still disputed. Day 14 starts a review and nothing more/,
      ),
    ).toBeVisible();
    expect(panel.getByText(/a new call or an extension does not settle it/)).toBeVisible();
    // The server offers a disputed fee more time (default offer of the data); the panel says the extension settles nothing of it.
    expect(panel.getByRole('button', { name: 'Grant the one extension' })).toBeVisible();
    expect(
      panel.getByText(/It gives more time and does not settle the disputed fee\./),
    ).toBeVisible();
  });
});

describeInterfaceStates('the held parcels', {
  loading: {
    test: async () => {
      open('/held-parcels', () => new Promise<Response>(() => undefined));
      expect(await screen.findByText('Loading held parcels')).toBeVisible();
    },
  },
  empty: {
    test: async () => {
      open('/held-parcels', () => heldPage([]));
      expect(await screen.findByRole('heading', { name: 'No held parcels yet' })).toBeVisible();
      expect(screen.getByText('No parcel is held right now.')).toBeVisible();
    },
  },
  'validation error': {
    test: async () => {
      open('/held-parcels', () =>
        refusal(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'query', pointer: '/category', rule: 'enum' }],
        }),
      );
      await alertSaying('That filter was not accepted. Choose one of the headings listed.');
      expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
    },
  },
  error: {
    test: async () => {
      open('/held-parcels', () => refusal(500, 'INTERNAL_ERROR'));
      await alertSaying('The held parcels could not be loaded.');
    },
  },
  retry: {
    test: async () => {
      let attempts = 0;
      const { user } = open('/held-parcels', () => {
        attempts += 1;
        return attempts === 1 ? refusal(503, 'SERVICE_UNAVAILABLE') : heldPage([heldParcel()]);
      });
      await alertSaying(/could not be loaded/);
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await table()).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      let reads = 0;
      const { user } = open(
        '/held-parcels',
        () => {
          reads += 1;
          return reads === 1 ? heldPage([heldParcel()]) : refusal(500, 'INTERNAL_ERROR');
        },
        WORK_KEYS,
        {
          [FOLLOW_UP(ORDER_A)]: () =>
            json(201, {
              id: ORDER_B,
              order_id: ORDER_A,
              purpose: 'FOLLOW_UP',
              follow_up_date: null,
            }),
        },
      );
      const panel = await openRow(user);
      await user.click(panel.getByRole('button', { name: 'Record a follow-up' }));
      const dialog = await screen.findByRole('alertdialog', {
        name: 'Record a follow-up for ACC-OR-7KQ2MZ?',
      });
      await user.selectOptions(within(dialog).getByLabelText(/What it is/), 'FOLLOW_UP');
      await user.type(within(dialog).getByRole('textbox', { name: /Note/ }), 'Later');
      await user.click(within(dialog).getByRole('button', { name: 'Record the follow-up' }));
      expect(
        await screen.findByText(
          'The held parcels could not be read again, so these rows may be out of date.',
        ),
      ).toBeVisible();
      expect(within(await table()).getByText('ACC-OR-7KQ2MZ')).toBeVisible();
    },
  },
  success: {
    test: async () => {
      open('/held-parcels');
      expect(within(await table()).getByText('ACC-OR-7KQ2MZ')).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open('/held-parcels', () => refusal(403, 'PERMISSION_DENIED'));
      await alertSaying('Your account can’t see held parcels.');
    },
  },
});
