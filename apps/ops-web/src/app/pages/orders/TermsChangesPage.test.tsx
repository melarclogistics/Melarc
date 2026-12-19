import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import { INTAKE_HUB_ID } from '../../../test-support/hub-intake-fixture';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import { captured } from '../../../test-support/orders-fixture';
import { renderApp } from '../../../test-support/render-app';
import { refusal, sessionWith, staffApi } from '../../../test-support/staff-api';

/**
 * `/order-terms-changes` and `/order-terms-changes/{id}` (`listOrderTermsChanges`, `getOrderTermsChange`, `decideOrderTermsChange`; S1.39g): **the checker's queue** for the requests to send a confirmed order to
 * another address, of both kinds. The price that was fixed never changes, a different price is added beside it; every amount is the server's and the page adds nothing up; a senior officer decides on the version read,
 * **naming the terms that were read**, under a key; and a decision the server refuses is told in plain words. Each break named below is one these tests catch. The answers are the ones the API gave (`test/fixtures/orders`).
 */
const ACCRA = { id: INTAKE_HUB_ID, display_name: 'Accra Hub' };
const CHECKER = ['hub.read', 'pricing.correction.create', 'pricing.correction.approve'];
const ASKER = ['hub.read', 'pricing.correction.create'];
const LIST = 'GET /order-terms-changes';
const ROUTE = captured('terms-change-route-requested');
const ROUTE_DECIDED = captured('terms-change-route-decided');
const REPRICE = captured('terms-change-reprice-requested');
const ID = ROUTE.id as string;
const READ = `GET /order-terms-changes/${ID}`;
const DECIDE = `POST /order-terms-changes/${ID}/decision`;
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;
const FORBIDDEN =
  /\b(?:intakes?|adjudicat\w*|itemi[sz]\w*|reconciliation|advisory|the server|token|reviewed_terms)\b/i;

const pageOf = (items: readonly unknown[]) => ({ items: [...items], next_page_token: null });

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  handlers: Record<string, Handler> = {},
  keys: readonly string[] = CHECKER,
  path = '/order-terms-changes',
) {
  api = installFakeApi(
    staffApi(sessionWith(keys, { authorized_hubs: [ACCRA] }), {
      [LIST]: () => json(200, pageOf([ROUTE, REPRICE])),
      [READ]: () => json(200, ROUTE, { ETag: '"t1"' }),
      ...handlers,
    }),
  );
  return renderApp(path);
}

const sent = (route: string) =>
  api.requests.filter(
    (request) =>
      `${request.method} ${new URL(request.url).pathname.replace('/api/v1', '')}` === route,
  );
const bodyOf = async (request: Request | undefined): Promise<Record<string, unknown>> =>
  request === undefined ? {} : ((await request.clone().json()) as Record<string, unknown>);
const listReads = () =>
  api.requests
    .filter((request) => new URL(request.url).pathname === '/api/v1/order-terms-changes')
    .map((request) => new URL(request.url).searchParams);

const table = async (): Promise<HTMLElement> => {
  const found = await screen.findByRole('table', { name: 'Changes of address' });
  await waitFor(() => {
    expect(found).not.toHaveAttribute('aria-busy', 'true');
  });
  return found;
};
const factOf = (label: string): HTMLElement | null => {
  const term = screen.getAllByText(label).find((element) => element.tagName === 'DT');
  return term?.nextElementSibling instanceof HTMLElement ? term.nextElementSibling : null;
};
const openFirst = async (user: ReturnType<typeof renderApp>['user']): Promise<void> => {
  await user.click(
    within(await table()).getByRole('button', {
      name: new RegExp(`Open the change: ${ROUTE.order_code as string}`),
    }),
  );
};

describe('the queue of the changes of address', () => {
  // Break caught: a difference worked out by the page (it is the server's), a state that is not the server's filter, or the diagnostic text.
  it('lists what waits for a decision, with where each order would go and what the price would do, in the server’s amounts', async () => {
    open();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Changes of address' }),
    ).toBeVisible();
    const rows = within(await table());
    expect(rows.getByText(ROUTE.order_code as string)).toBeVisible();
    expect(rows.getByText(REPRICE.order_code as string)).toBeVisible();
    // A route that keeps the price says nothing moves; a repricing says by how much, as the server gave it.
    expect(rows.getByText('No difference')).toBeVisible();
    expect(rows.getByText('GH₵45.00 more')).toBeVisible();
    expect(rows.getAllByText('Waiting for a decision').length).toBeGreaterThan(0);
    expect(listReads()[0]?.get('state')).toBe('REQUESTED');
    const views = within(screen.getByRole('tablist', { name: 'Views of the changes of address' }));
    expect(views.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Waiting',
      'Approved',
      'Rejected',
      'All',
    ]);
    expect(document.body.textContent).not.toMatch(FORBIDDEN);
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
  });

  it('asks the server for the view the officer chose and filters nothing itself', async () => {
    const { user } = open({ [LIST]: () => json(200, pageOf([])) });
    await screen.findByRole('tablist', { name: 'Views of the changes of address' });
    await user.click(screen.getByRole('tab', { name: 'Approved' }));
    await waitFor(() => {
      expect(listReads().some((read) => read.get('state') === 'APPROVED')).toBe(true);
    });
    await user.click(screen.getByRole('tab', { name: 'All' }));
    await waitFor(() => {
      expect(listReads().some((read) => read.get('state') === 'all')).toBe(true);
    });
  });

  it('says what an empty view means, in its own words', async () => {
    const { user } = open({ [LIST]: () => json(200, pageOf([])) });
    expect(await screen.findByText('Nothing is waiting for a decision.')).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Rejected' }));
    expect(await screen.findByText('No change of address has been rejected yet.')).toBeVisible();
  });
});

describe('a change opened beside the list', () => {
  // Break caught: a price drawn as changed when the server said it stays, a figure the server did not give, the kind of the change left unsaid, or who is told left out.
  it('shows where it goes now and where it would go, the price now and after, how it is paid, and who is told', async () => {
    const { user } = open();
    await openFirst(user);
    expect(await screen.findByText('Goes now to')).toBeVisible();
    expect(factOf('Goes now to')).toHaveTextContent('12 Madina Estate, near the market');
    // The area is told in the words of the floor and never as the server's code.
    expect(factOf('Goes now to')).not.toHaveTextContent(/ACCRA_TEMA|KASOA_CORRIDOR/);
    expect(factOf('Would go to')).toHaveTextContent('5 Adenta Road, behind the church');
    expect(factOf('What changes')).toHaveTextContent(
      'Same price. The new address is in the same service area, so the price stays.',
    );
    expect(factOf('Price now')).toHaveTextContent('GH₵35.00');
    expect(factOf('Price after')).toHaveTextContent('GH₵35.00');
    expect(factOf('Difference')).toHaveTextContent('No difference');
    expect(factOf('People told')).toHaveTextContent(
      'Nobody needs telling: the price does not change.',
    );
    expect(factOf('Reason given')).toHaveTextContent('The recipient gave the address again');
    expect(screen.getByRole('link', { name: ROUTE.order_code as string })).toHaveAttribute(
      'href',
      expect.stringMatching(/^\/orders\//),
    );
    expect(document.body.textContent).not.toMatch(FORBIDDEN);
  });

  it('says a repricing is a new price, by how much, and that the sender is told', async () => {
    const { user } = open({
      [`GET /order-terms-changes/${REPRICE.id as string}`]: () =>
        json(200, REPRICE, { ETag: '"r1"' }),
    });
    await user.click(
      within(await table()).getByRole('button', {
        name: new RegExp(`Open the change: ${REPRICE.order_code as string}`),
      }),
    );
    expect(await screen.findByText('Price after')).toBeVisible();
    // On a corridor's batch day a move into the corridor keeps the price, so the words say the price is worked out again and never that it changes (D-08-15).
    expect(factOf('What changes')).toHaveTextContent(
      'New price. The new address is in another service area, so the price is worked out again.',
    );
    expect(factOf('Price now')).toHaveTextContent('GH₵35.00');
    expect(factOf('Price after')).toHaveTextContent('GH₵80.00');
    expect(factOf('Difference')).toHaveTextContent('GH₵45.00 more');
    expect(factOf('People told')).toHaveTextContent(
      'When this is approved each person whose own share changes is told what they will pay. A person whose share does not change is told nothing. Each notice is sent only once its wording is approved.',
    );
  });

  // Break caught: the act of a decider offered to an account that may not decide, or no word of who does.
  it('offers the decision to a senior officer, and tells an account that may not decide who does', async () => {
    const { user } = open({}, ASKER);
    await openFirst(user);
    expect(await screen.findByText('A senior officer decides this.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });

  // Break caught: an approval sent without a confirmation, without the version read, without a key, or without naming the terms that were read.
  it('approves on the version read, naming the terms that were read, under a key, after a confirmation, and says it did', async () => {
    let reads = 0;
    const { user } = open({
      [READ]: () => {
        reads += 1;
        return reads === 1
          ? json(200, ROUTE, { ETag: '"t1"' })
          : json(200, ROUTE_DECIDED, { ETag: '"t2"' });
      },
      [DECIDE]: () => json(200, ROUTE_DECIDED, { ETag: '"t2"' }),
    });
    await openFirst(user);
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('Approve this change of address?')).toBeVisible();
    expect(dialog.getByText(/The price and who pays stay exactly as they are\./)).toBeVisible();
    expect(sent(DECIDE)).toHaveLength(0);
    await user.type(dialog.getByLabelText(/Note \(optional\)/), 'Agreed with the vendor');
    await user.click(dialog.getByRole('button', { name: 'Yes, approve' }));

    expect(await screen.findByText('The change of address was approved.')).toBeVisible();
    const request = sent(DECIDE)[0];
    expect(request?.headers.get('If-Match')).toBe('"t1"');
    expect(request?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(await bodyOf(request)).toEqual({
      decision: 'APPROVE',
      reviewed_terms: ROUTE.reviewed_terms,
      note: 'Agreed with the vendor',
    });
    await waitFor(() => {
      expect(listReads().length).toBeGreaterThan(1);
    });
  });

  it('rejects naming no terms, with no note, and sends none', async () => {
    const { user } = open({
      [DECIDE]: () =>
        json(
          200,
          {
            ...ROUTE_DECIDED,
            state: 'REJECTED',
            resulting_allocation: null,
            resulting_commercial_state: null,
            sequence: null,
          },
          { ETag: '"t2"' },
        ),
    });
    await openFirst(user);
    await user.click(await screen.findByRole('button', { name: 'Reject' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('Reject this change of address?')).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Yes, reject' }));
    expect(await screen.findByText('The change of address was rejected.')).toBeVisible();
    expect(await bodyOf(sent(DECIDE)[0])).toEqual({ decision: 'REJECT' });
  });

  // Break caught: a decision the server refused because a notice it needs could not be written, drawn as saved, or told in the words of a fault.
  it('tells in plain words that the notices could not be recorded, and that nothing was changed', async () => {
    const { user } = open({ [DECIDE]: () => refusal(422, 'NOTIFICATION_FAILED') });
    await openFirst(user);
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Yes, approve' }));
    expect(
      await dialog.findByText(
        'The notices this change needs could not be recorded, so nothing was changed. If the recipient’s number is not a usable one, correct it first. You can try again, or reject this request.',
      ),
    ).toBeVisible();
    expect(screen.queryByText('The change of address was approved.')).toBeNull();
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
  });

  it('tells that a different officer decides a change the account asked for', async () => {
    const { user } = open({ [DECIDE]: () => refusal(422, 'SELF_APPROVAL_FORBIDDEN') });
    await openFirst(user);
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Yes, approve' }));
    expect(
      await dialog.findByText('A different officer decides a change you asked for.'),
    ).toBeVisible();
  });

  // Break caught: a decided change offered for a decision again, or what it did left out.
  it('shows a decided change as decided, with what the approval did, and offers no decision', async () => {
    const { user } = open({
      [LIST]: () => json(200, pageOf([ROUTE_DECIDED])),
      [READ]: () => json(200, ROUTE_DECIDED, { ETag: '"t2"' }),
    });
    await user.click(await screen.findByRole('tab', { name: 'Approved' }));
    await openFirst(user);
    expect(await screen.findByText('What the approval did')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByText('A senior officer decides this.')).toBeNull();
  });
});

describe('what became of the notices of an approved change (Run K)', () => {
  const REPRICE_DECIDED = captured('terms-change-reprice-decided');
  const HELD = captured('terms-change-reprice-held');
  const SENT = captured('terms-change-reprice-sent');
  const told = async (change: Record<string, unknown>): Promise<HTMLElement> => {
    const { user } = open({
      [LIST]: () => json(200, pageOf([change])),
      [`GET /order-terms-changes/${change.id as string}`]: () =>
        json(200, change, { ETag: '"t2"' }),
    });
    await user.click(await screen.findByRole('tab', { name: 'Approved' }));
    await user.click(
      within(await table()).getByRole('button', {
        name: new RegExp(`Open the change: ${change.order_code as string}`),
      }),
    );
    expect(await screen.findByText('People told')).toBeVisible();
    const fact = factOf('People told');
    if (fact === null) throw new Error('the fact of who was told is not on the page');
    return fact;
  };

  // Break caught: a notice that has not gone told as sent, or the approval told as having reached nobody.
  it('says the notice is waiting to be sent when the change has just been approved, and tells nobody else', async () => {
    const fact = await told(REPRICE_DECIDED);
    // The sender's own share did not move (the recipient pays), so only the recipient is told.
    expect(fact).toHaveTextContent('The recipient’s text is waiting to be sent.');
    expect(fact).not.toHaveTextContent(/sender|vendor/i);
  });

  // Break caught: a held notice drawn as if it were sent, or its reason left out (the words nobody approved yet).
  it('says a notice that was held back was not sent, and why, in plain words', async () => {
    const fact = await told(HELD);
    expect(fact).toHaveTextContent(
      'The recipient’s text was not sent: its words are not approved yet.',
    );
    expect(fact).not.toHaveTextContent(/was sent|delivered/);
  });

  // Break caught: a text that the network has not confirmed drawn as delivered.
  it('says what was sent and what was delivered apart, and draws no number, text or code', async () => {
    const fact = await told(SENT);
    expect(fact).toHaveTextContent(
      'The recipient’s text was sent; the network has not confirmed it yet.',
    );
    expect(fact).not.toHaveTextContent(/delivered/);
    expect(document.body.textContent).not.toMatch(/\+233|\b024\d{7}\b/);
    expect(document.body.textContent).not.toMatch(FORBIDDEN);
  });
});

describe('a change that moves the delivery day (B9-08)', () => {
  const MOVES = captured('terms-change-reprice-moves-day');

  // Break caught: a checker who approves a change of day and price without being shown the day (the member was dropped by the judge and no page drew it), or words that say the address is in another
  // service area when only the day moves.
  it('shows the day the order would be delivered on, beside where it goes and the price', async () => {
    open(
      {
        [`GET /order-terms-changes/${MOVES.id as string}`]: () =>
          json(200, MOVES, { ETag: '"m1"' }),
      },
      CHECKER,
      `/order-terms-changes/${MOVES.id as string}`,
    );
    expect(await screen.findByText('Would be delivered on')).toBeVisible();
    expect(factOf('Would be delivered on')).toHaveTextContent('Mon 28 Dec 2026');
    expect(factOf('What changes')).toHaveTextContent(
      'New price. The delivery day changes, so the price for the new day is worked out again.',
    );
    expect(factOf('Price now')).toHaveTextContent('GH₵35.00');
    expect(factOf('Price after')).toHaveTextContent('GH₵80.00');
    expect(factOf('Difference')).toHaveTextContent('GH₵45.00 more');
    expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
  });

  // Break caught: a day drawn for a change that does not move it.
  it('shows no day for a change that keeps it', async () => {
    const { user } = open();
    await openFirst(user);
    expect(await screen.findByText('Goes now to')).toBeVisible();
    expect(screen.queryByText('Would be delivered on')).toBeNull();
  });
});

describe('a change on a page of its own', () => {
  it('is read by its own address, for a link followed from an order', async () => {
    open({}, CHECKER, `/order-terms-changes/${ID}`);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Changes of address' }),
    ).toBeVisible();
    expect(await screen.findByText('Goes now to')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
    // The way back is the breadcrumb, and the menu's entry has the same name and the same address.
    for (const link of screen.getAllByRole('link', { name: 'Changes of address' })) {
      expect(link).toHaveAttribute('href', '/order-terms-changes');
    }
  });

  it('is told as not found when the change is not there, or the address is not a change’s', async () => {
    open({ [READ]: () => refusal(404, 'NOT_FOUND') }, CHECKER, `/order-terms-changes/${ID}`);
    expect(await screen.findByRole('alert')).toHaveTextContent('This change could not be found.');
  });
});

describeInterfaceStates('the queue of the changes of address', {
  loading: {
    test: async () => {
      open({ [LIST]: () => new Promise<Response>(() => undefined) });
      expect(await screen.findByText(/Loading/)).toBeVisible();
    },
  },
  empty: {
    test: async () => {
      open({ [LIST]: () => json(200, pageOf([])) });
      expect(await screen.findByText('Nothing is waiting for a decision.')).toBeVisible();
    },
  },
  'validation error': {
    test: async () => {
      open({
        [LIST]: () =>
          refusal(400, 'VALIDATION_FAILED', {
            violations: [{ in: 'query', pointer: '/state', rule: 'enum' }],
          }),
      });
      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeVisible();
      });
      expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
    },
  },
  error: {
    test: async () => {
      open({ [LIST]: () => refusal(500, 'INTERNAL_ERROR') });
      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeVisible();
      });
      expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
    },
  },
  retry: {
    test: async () => {
      let attempts = 0;
      const { user } = open({
        [LIST]: () => {
          attempts += 1;
          return attempts === 1 ? refusal(503, 'SERVICE_UNAVAILABLE') : json(200, pageOf([ROUTE]));
        },
      });
      await user.click(await screen.findByRole('button', { name: /Retry|Try again/ }));
      expect(within(await table()).getByText(ROUTE.order_code as string)).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      const { user } = open({ [DECIDE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'stale' }) });
      await openFirst(user);
      await user.click(await screen.findByRole('button', { name: 'Approve' }));
      const dialog = within(await screen.findByRole('alertdialog'));
      await user.click(dialog.getByRole('button', { name: 'Yes, approve' }));
      expect(await dialog.findByText(/decided or changed after you opened it/)).toBeVisible();
    },
  },
  success: {
    test: async () => {
      open();
      expect(within(await table()).getByText(ROUTE.order_code as string)).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open({ [LIST]: () => refusal(403, 'PERMISSION_DENIED') });
      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeVisible();
      });
      expect(screen.queryByText(ROUTE.order_code as string)).toBeNull();
    },
  },
});
