import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  ORDER_A,
  ORDER_B,
  ORDER_C,
  RUN_ID,
  TODAY_RUN_CODE,
  confirmationApi,
  contactsList,
  countsByView,
  deliveryDay,
  maskedCard,
  oneRun,
  queueEntry,
  queueItem,
  queuePage,
  record,
  reasonsAnswer,
  WORK_KEYS,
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
import { renderApp } from '../../../../test-support/render-app';
import { refusal } from '../../../../test-support/staff-api';
import { stubViewport } from '../../../../test-support/viewport';

/**
 * `/pre-dispatch-confirmation` (`listRecipientConfirmations`, `lookupRecords`; SLICE-002, E2, R1). The queue of the parcels waiting for a call, as the server lists it: it **opens on Needs Ops**, shows the
 * five views with the distinct counts the server gave (never summed), finds a parcel by name, reference or exact number without the text ever reaching an address, lists every parcel of a shared number
 * across the views, marks a row that changed under the officer, and **draws no number in full**: the number to dial is the authorised record's.
 */
const LIST = 'GET /recipient-confirmations';
const SEARCH = 'POST /ops/lookup';
const RECORD = (id: string) => `GET /orders/${id}/confirmation`;
const CONTACTS = (id: string) => `GET /orders/${id}/contacts`;
const REASONS = 'GET /reason-definitions';

let api: FakeApi;
let view: ReturnType<typeof renderApp>;
let restoreViewport: (() => void) | undefined;
afterEach(() => {
  restoreViewport?.();
  restoreViewport = undefined;
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  handler: Handler = () => queuePage([queueItem()]),
  keys: readonly string[] = WORK_KEYS,
  handlers: Record<string, Handler> = {},
  path = '/pre-dispatch-confirmation',
) {
  api = installFakeApi(confirmationApi(keys, { [LIST]: handler, ...handlers }));
  view = renderApp(path);
  return view;
}

const queueRequests = () =>
  api.requests.filter(
    (request) => new URL(request.url).pathname === '/api/v1/recipient-confirmations',
  );
const queryOf = (index = -1) => new URL(queueRequests().at(index)?.url ?? 'http://x/').searchParams;
const alertSaying = async (text: string | RegExp): Promise<HTMLElement> => {
  await waitFor(() => {
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });
  return screen.getByRole('alert');
};
const table = async (): Promise<HTMLElement> => {
  const found = await screen.findByRole('table', { name: 'Parcels waiting for a call' });
  await waitFor(() => {
    expect(found).not.toHaveAttribute('aria-busy', 'true');
  });
  return found;
};

const recordHandlers = (
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, Handler> => ({
  [RECORD(id)]: () => json(200, record({ order_id: id, ...overrides })),
  [CONTACTS(id)]: () => contactsList(),
  [REASONS]: reasonsAnswer,
});

describe('the queue of the calls to recipients', () => {
  it('opens on Needs Ops with the five views and the distinct counts, and draws no number in full', async () => {
    open(() =>
      queuePage([
        queueItem(),
        queueItem({
          order_id: ORDER_B,
          card: maskedCard({
            order_id: ORDER_B,
            order_code: 'ACC-OR-9XM4TQ',
            recipient_name: 'Kofi Boateng',
          }),
        }),
      ]),
    );

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Recipient confirmation' }),
    ).toBeVisible();
    expect(document.title).toBe('Recipient confirmation · Melarc Ops Portal');
    const rows = within(await table()).getAllByRole('rowheader');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('ACC-OR-7KQ2MZ'),
      expect.stringContaining('ACC-OR-9XM4TQ'),
    ]);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Needs Ops2',
      'On hold1',
      'Rider calls3',
      'Confirmed4',
      'All9',
    ]);
    // The views overlap: 2 + 1 + 3 + 4 is not 9, and nothing is added up.
    expect(screen.queryByText('10')).toBeNull();
    expect(queryOf().get('view')).toBe('NEEDS_OPS');
    // A staff list draws a masked hint and never a whole number.
    expect(within(await table()).getAllByText('+233 ***** 567').length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/\+233\s?\d{9}/);
  });

  // Break caught: a list that takes a number in full from an answer and draws it.
  it('refuses a list that carries a number in full', async () => {
    open(() =>
      queuePage([queueItem({ card: { ...maskedCard(), recipient_phone: '+233240123567' } })]),
    );
    await alertSaying('could not be loaded');
    expect(document.body.textContent).not.toContain('+233240123567');
  });

  it('keeps the officer’s view and run in the address, and asks the server for each', async () => {
    const { user } = open(
      () => queuePage([queueItem()]),
      WORK_KEYS,
      { 'GET /delivery-runs': oneRun },
      '/pre-dispatch-confirmation?view=ON_HOLD&run=' + RUN_ID,
    );
    await table();
    expect(queryOf().get('view')).toBe('ON_HOLD');
    expect(queryOf().get('delivery_run_id')).toBe(RUN_ID);
    expect(screen.getByRole('tab', { name: /On hold/ })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText(`Run: ${TODAY_RUN_CODE}`)).toBeVisible();
    // The held parcels page is one link away from the On hold view.
    expect(screen.getByRole('link', { name: 'the held parcels page' })).toHaveAttribute(
      'href',
      '/held-parcels',
    );
    await user.click(screen.getByRole('tab', { name: /Confirmed/ }));
    await waitFor(() => {
      expect(queryOf().get('view')).toBe('CONFIRMED');
    });
    expect(queryOf().get('delivery_run_id')).toBe(RUN_ID);
  });

  // Break caught: a search that puts what was typed (a name, a number) in the address, or lists the other kinds of record.
  it('finds a parcel by what was typed, asks in the body and never in the address, and routes to the record', async () => {
    const { user, router } = open(() => queuePage([queueItem()]), WORK_KEYS, {
      [SEARCH]: () =>
        json(200, {
          items: [
            {
              kind: 'RECIPIENT_CONFIRMATION',
              id: ORDER_A,
              code: 'ACC-OR-7KQ2MZ',
              title: 'Ama Mensah',
              state: 'AWAITING_ATTEMPT',
              phone_hint: '+233 ***** 567',
              service_date: '2026-12-19',
            },
            { kind: 'RIDER', id: ORDER_C, title: 'A rider the palette finds' },
          ],
        }),
      ...recordHandlers(ORDER_A),
    });
    await table();
    await user.type(screen.getByRole('searchbox', { name: 'Find a recipient' }), '0240123567');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const found = await screen.findByRole('region', { name: 'Find a recipient' });
    const open1 = await within(found).findByRole('button', {
      name: /Open ACC-OR-7KQ2MZ, Ama Mensah/,
    });
    expect(screen.queryByText('A rider the palette finds')).toBeNull();
    const asked = api.requests.find(
      (request) =>
        request.method === 'POST' && new URL(request.url).pathname === '/api/v1/ops/lookup',
    );
    expect(asked).toBeDefined();
    expect(await asked?.clone().json()).toEqual({ q: '0240123567' });
    expect(new URL(asked?.url ?? 'http://x/').search).toBe('');
    expect(router.state.location.search).toBe('');
    await user.click(open1);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/pre-dispatch-confirmation/${ORDER_A}`);
    });
    expect(router.state.location.search).toBe('');
    expect(await screen.findByRole('heading', { level: 1, name: 'ACC-OR-7KQ2MZ' })).toBeVisible();
  });

  // Break caught: a shared number that opens a parcel for the officer, stops silently at 50, or loses the hub and the run.
  it('lists every parcel of a shared number across the views, says the search was cut, and asks again for the choice', async () => {
    const { user, router } = open(
      (request) => {
        const ask = new URL(request.url).searchParams;
        return ask.get('same_number_as') === ORDER_A
          ? queuePage(
              [
                queueItem(),
                queueItem({
                  order_id: ORDER_B,
                  card: maskedCard({ order_id: ORDER_B, order_code: 'ACC-OR-9XM4TQ' }),
                }),
              ],
              { counts_by_view: countsByView({ all: 51 }) },
            )
          : queuePage([queueItem()]);
      },
      WORK_KEYS,
      {
        'GET /delivery-runs': oneRun,
        [SEARCH]: () =>
          json(200, {
            recipient_calls_truncated: true,
            items: [
              {
                kind: 'RECIPIENT_CONFIRMATION',
                id: ORDER_A,
                code: 'ACC-OR-7KQ2MZ',
                title: 'Ama Mensah',
                phone_hint: '+233 ***** 567',
              },
              {
                kind: 'RECIPIENT_CONFIRMATION',
                id: ORDER_B,
                code: 'ACC-OR-9XM4TQ',
                title: 'Ama Mensah',
                phone_hint: '+233 ***** 567',
              },
            ],
          }),
      },
      `/pre-dispatch-confirmation?run=${RUN_ID}`,
    );
    await table();
    await user.type(screen.getByRole('searchbox', { name: 'Find a recipient' }), '0240123567');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('These parcels match. Choose the one you mean.')).toBeVisible();
    // Nothing opened by itself.
    expect(router.state.location.pathname).toBe('/pre-dispatch-confirmation');
    // The lookup keeps the run of the queue.
    const lookup = api.requests.find(
      (request) =>
        request.method === 'POST' && new URL(request.url).pathname === '/api/v1/ops/lookup',
    );
    expect(await lookup?.clone().json()).toEqual({ q: '0240123567', delivery_run_id: RUN_ID });
    expect(
      screen.getByText('More than 50 parcels have this number. Show all of them.'),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Show all of them' }));
    await waitFor(() => {
      expect(queryOf().get('same_number_as')).toBe(ORDER_A);
    });
    expect(queryOf().get('view')).toBe('ALL');
    expect(queryOf().get('delivery_run_id')).toBe(RUN_ID);
    expect(router.state.location.search).toContain(`same_number_as=${ORDER_A}`);
    expect(router.state.location.search).not.toContain('0240123567');
    expect(await screen.findByText(/Showing every parcel that shares one number/)).toBeVisible();
    // The search is asked again for the new list: what was found before is gone, and the officer chooses a parcel again.
    expect(screen.queryByText('These parcels match. Choose the one you mean.')).toBeNull();
    expect(screen.getByRole('tab', { name: /All/ })).toHaveAttribute('aria-selected', 'true');
  });

  // Break caught: a row replaced under the officer's hand, or a change in who is calling that the record's version does not carry never seen.
  it('marks a row that changed since the last read, by the call and the text as well as by the version', async () => {
    let first = true;
    const { user } = open(() => {
      const caller = first
        ? undefined
        : {
            actor_type: 'OPS',
            actor_id: ORDER_C,
            mine: false,
            claimed_at: '2026-12-19T08:31:00.000Z',
            expires_at: '2026-12-19T08:41:00.000Z',
            takeover: false,
          };
      first = false;
      return queuePage([queueItem(caller === undefined ? {} : { current_caller: caller })]);
    });
    await table();
    expect(document.querySelector('[data-changed="true"]')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Refresh/ }));
    await waitFor(() => {
      expect(document.querySelector('[data-changed="true"]')).not.toBeNull();
    });
    // The record's version did not move, and the row still says who is calling, as the read gives it and without a name.
    expect(await screen.findByText('An officer is calling')).toBeVisible();
  });

  // Break caught: a record that opens on a narrow screen as a cramped panel, or a way back that loses the view and the run.
  it('opens the record as a page on a narrow screen, and comes back to the same view and run', async () => {
    restoreViewport = stubViewport('narrow').restore;
    const { user, router } = open(
      () => queuePage([queueItem()]),
      WORK_KEYS,
      {
        'GET /delivery-runs': oneRun,
        ...recordHandlers(ORDER_A),
      },
      `/pre-dispatch-confirmation?view=ON_HOLD&run=${RUN_ID}`,
    );
    const opener = await screen.findByRole('button', { name: /Open ACC-OR-7KQ2MZ, Ama Mensah/ });
    await user.click(opener);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/pre-dispatch-confirmation/${ORDER_A}`);
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'ACC-OR-7KQ2MZ' })).toBeVisible();
    await user.click(screen.getByRole('link', { name: 'Back to recipient confirmation' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/pre-dispatch-confirmation');
    });
    expect(router.state.location.search).toBe(`?view=ON_HOLD&run=${RUN_ID}`);
    expect(screen.getByRole('tab', { name: /On hold/ })).toHaveAttribute('aria-selected', 'true');
    // The parcel the officer came from has the focus again, once the queue is read again.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Open ACC-OR-7KQ2MZ, Ama Mensah/ })).toHaveFocus();
    });
  });

  // Break caught: a record opened beside the list that needs a permission the list does not, or that hides what the officer may do.
  it('opens the record beside the list for an officer who may only read, and offers no act', async () => {
    const { user } = open(
      () => queuePage([queueItem()]),
      ['dispatch.read'],
      recordHandlers(ORDER_A),
    );
    await table();
    await user.click(screen.getByRole('button', { name: /Open ACC-OR-7KQ2MZ, Ama Mensah/ }));
    const panel = await screen.findByRole('region', { name: 'Details of ACC-OR-7KQ2MZ' });
    expect(await within(panel).findByText('+233240123567')).toBeVisible();
    expect(
      within(panel).getByText(/Your account can’t work the calls to recipients/),
    ).toBeVisible();
    expect(within(panel).queryByRole('button', { name: 'Record the call' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Start the call' })).toBeNull();
    expect(
      within(panel).getByText(/Your account can’t see what became of a sender’s notices/),
    ).toBeVisible();
    // The reasons are asked for only by an officer who can record a call that did not get through.
    expect(
      api.requests.some(
        (request) => new URL(request.url).pathname === '/api/v1/reason-definitions',
      ),
    ).toBe(false);
  });

  it('is told a refusal of the list in the words of the capability', async () => {
    open(() => refusal(403, 'PERMISSION_DENIED'));
    await alertSaying('Your account can’t see the calls to recipients.');
  });
});

describe('the delivery day facts on a row', () => {
  it('says the rider still has to call, without taking the call from them', async () => {
    open(
      () =>
        queuePage([
          queueItem({
            delivery_day: deliveryDay({ call_required: true }),
            queue: queueEntry({
              next_step: 'CALL_ON_THE_DAY',
              released: true,
              run_state: 'DRAFT',
              rider: { id: ORDER_C, name: 'Yaw Owusu' },
            }),
            delivery_run_id: RUN_ID,
          }),
        ]),
      WORK_KEYS,
      { 'GET /delivery-runs': oneRun },
    );
    const row = (await table()).querySelector('tbody tr');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText('Call on the delivery day')).toBeVisible();
    expect(within(row as HTMLElement).getByText('Yaw Owusu')).toBeVisible();
  });
});

describeInterfaceStates('the queue of the calls to recipients', {
  loading: {
    test: async () => {
      open(() => new Promise<Response>(() => undefined));
      expect(await screen.findByText('Loading parcels')).toBeVisible();
    },
  },
  empty: {
    test: async () => {
      open(() => queuePage([], { counts_by_view: countsByView({ needs_ops: 0 }) }));
      expect(await screen.findByRole('heading', { name: 'No parcels yet' })).toBeVisible();
      expect(screen.getByText('Nothing needs Ops right now.')).toBeVisible();
    },
  },
  'validation error': {
    test: async () => {
      open(() =>
        refusal(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'query', pointer: '/view', rule: 'enum' }],
        }),
      );
      await alertSaying('That filter was not accepted.');
      expect(screen.queryByText(/Diagnostic text that must never reach a screen/)).toBeNull();
    },
  },
  error: {
    test: async () => {
      open(() => refusal(500, 'INTERNAL_ERROR'));
      await alertSaying('The parcels waiting for a call could not be loaded');
    },
  },
  retry: {
    test: async () => {
      let attempts = 0;
      const { user } = open(() => {
        attempts += 1;
        return attempts === 1 ? refusal(503, 'SERVICE_UNAVAILABLE') : queuePage([queueItem()]);
      });
      await alertSaying(/could not be loaded/);
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      expect(
        await screen.findByRole('table', { name: 'Parcels waiting for a call' }),
      ).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      let reads = 0;
      const { user } = open(() => {
        reads += 1;
        return reads === 1 ? queuePage([queueItem()]) : refusal(503, 'SERVICE_UNAVAILABLE');
      });
      await table();
      await user.click(screen.getByRole('button', { name: /Refresh/ }));
      expect(
        await screen.findByText(/could not be read again, so these rows may be out of date/),
      ).toBeVisible();
      expect(screen.getByRole('table', { name: 'Parcels waiting for a call' })).toBeVisible();
    },
  },
  success: {
    test: async () => {
      open(() => queuePage([queueItem()]));
      expect(within(await table()).getByText('Ama Mensah')).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open(() => refusal(403, 'PERMISSION_DENIED'));
      await alertSaying('Your account can’t see the calls to recipients');
    },
  },
});

/**
 * **The last call of a parcel in the queue** (SLICE-002, Batch 12, the queue's wording of finding A of the independent review of Batch 11). A queue item carries the outcome and no day, so a reschedule is
 * told in words that are true of a call that asked for another day and of one that reached the recipient and agreed nothing; the other outcomes are told as they were, with who made the call.
 */
describe('the last call in the queue', () => {
  // Break caught: a reschedule told as "Asked for another day" for a call that may have agreed nothing, which claims a day nobody asked for.
  it.each([
    ['reschedule', 'OPS', 'Arrangement discussed (office)'],
    ['reschedule', 'RIDER', 'Arrangement discussed (rider)'],
    ['unreachable', 'OPS', 'Not reached (office)'],
    ['confirmed', 'RIDER', 'Confirmed (rider)'],
    ['address_correction', 'OPS', 'Gave another address (office)'],
  ])('tells a %s by %s as "%s"', async (outcome, by, words) => {
    open(() =>
      queuePage([
        queueItem({
          state: 'DETAILS_CORRECTION_REQUIRED',
          last_outcome: outcome,
          last_attempted_by: by,
        }),
      ]),
    );
    const rows = await table();
    expect(within(rows).getByText(words)).toBeVisible();
    expect(within(rows).queryByText(/another day/i)).toBeNull();
  });

  it('says nothing of the last call for a parcel that has had none', async () => {
    open(() => queuePage([queueItem()]));
    const rows = await table();
    expect(within(rows).queryByText(/\((office|rider)\)/)).toBeNull();
  });
});
