import {
  act,
  screen,
  waitFor,
  within,
  type BoundFunctions,
  type queries,
} from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { ORDERS_WORDS } from '../../../platform/problem/orders-copy';
import { formatInstant } from '../../../platform/time/format-time';
import { serviceDateText } from '../pickup/pickup-presentation';
import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import { INTAKE_HUB_ID } from '../../../test-support/hub-intake-fixture';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import { captured, termsChangeWithShares } from '../../../test-support/orders-fixture';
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

  // Break caught (Batch 13, B3): the checker left to decide on a page that is silent about what it cannot know, or a link to the call offered to a session that cannot open it.
  it('says what the page does not show of a change that waits, and where to look, and does not offer the call to a session that does not read the calls', async () => {
    open({}, CHECKER, `/order-terms-changes/${ID}`);
    expect(await screen.findByText(ORDERS_WORDS.terms.notShown.lead)).toBeVisible();
    expect(
      screen.getByRole('link', { name: ORDERS_WORDS.terms.notShown.openOrder }),
    ).toHaveAttribute('href', `/orders/${ROUTE.order_id as string}`);
    expect(screen.queryByRole('link', { name: ORDERS_WORDS.terms.notShown.openCall })).toBeNull();
  });

  it('offers the call, which shows what the recipient agreed, to a session that reads the calls', async () => {
    open({}, [...CHECKER, 'dispatch.read'], `/order-terms-changes/${ID}`);
    expect(await screen.findByText(ORDERS_WORDS.terms.notShown.lead)).toBeVisible();
    expect(
      screen.getByRole('link', { name: ORDERS_WORDS.terms.notShown.openCall }),
    ).toHaveAttribute('href', `/pre-dispatch-confirmation/${ROUTE.order_id as string}`);
  });

  it('says nothing of what is not shown for a change that was decided', async () => {
    open(
      { [READ]: () => json(200, ROUTE_DECIDED, { ETag: '"t2"' }) },
      CHECKER,
      `/order-terms-changes/${ID}`,
    );
    expect(await screen.findByText('Goes now to')).toBeVisible();
    expect(screen.queryByText(ORDERS_WORDS.terms.notShown.lead)).toBeNull();
  });

  it('is told as not found when the change is not there, or the address is not a change’s', async () => {
    open({ [READ]: () => refusal(404, 'NOT_FOUND') }, CHECKER, `/order-terms-changes/${ID}`);
    expect(await screen.findByRole('alert')).toHaveTextContent('This change could not be found.');
  });
});

/**
 * **A price that raises a share, completed for the checker** (the review of Batch 11, finding D; AC-SLICE-002-46): the change shows, before anything is approved, what each payer pays now and after, which way it
 * goes and who is told; **the sender's consent is asked for only where the sender's own share goes up**, nothing chosen and nothing filled in, and an approval that needs it is not sent without both its parts; **the
 * consent is sent in the request of the terms it was typed for and never with other terms**; a lost answer is sent again as it was; and **the recipient's own agreement is a record of a call that this page neither gives
 * nor takes for granted**. A proposed share is never worded as agreed to or charged before the decision. The answers are the ones the API gave (`test/fixtures/orders`), with another split of the same price where a
 * test needs the sender's share to move (`termsChangeWithShares`): the shape is the API's and the judge reads them as it reads the API's.
 */
describe('a price that raises a share (review of Batch 11, finding D)', () => {
  const K = ORDERS_WORDS.terms;
  /** The captured repricing: the recipient pays, and its share goes up from GH₵35.00 to GH₵80.00; the sender pays nothing before or after. */
  const RECIPIENT_RISE = captured('terms-change-reprice-requested');
  const none = { sender_minor: 0, recipient_minor: 0 };
  const SENDER_RISE = termsChangeWithShares(
    RECIPIENT_RISE,
    { ...none, sender_minor: 3500 },
    { ...none, sender_minor: 8000 },
  );
  const SENDER_FALLS = termsChangeWithShares(
    RECIPIENT_RISE,
    { ...none, sender_minor: 8000 },
    { ...none, sender_minor: 3500 },
  );
  const BOTH_RISE = termsChangeWithShares(
    RECIPIENT_RISE,
    { sender_minor: 1000, recipient_minor: 2500 },
    { sender_minor: 3000, recipient_minor: 5000 },
  );
  /** A change of the day (B9-08) that raises the sender's share. */
  const SENDER_RISE_DAY = termsChangeWithShares(
    captured('terms-change-reprice-moves-day'),
    { ...none, sender_minor: 3500 },
    { ...none, sender_minor: 8000 },
  );
  const idOf = (change: Record<string, unknown>): string => change.id as string;
  const readOf = (change: Record<string, unknown>): string =>
    `GET /order-terms-changes/${idOf(change)}`;
  const decisionOf = (change: Record<string, unknown>): string =>
    `POST /order-terms-changes/${idOf(change)}/decision`;
  /** The change as the API answers once it is approved: the portions the proposal gave are the result. */
  const approvedOf = (change: Record<string, unknown>): Record<string, unknown> => {
    const decided = captured('terms-change-reprice-decided');
    const proposed = change.proposed as { payer_allocation: unknown; commercial_state: string };
    return {
      ...change,
      state: 'APPROVED',
      approved_by: decided.approved_by,
      approved_by_name: decided.approved_by_name,
      resulting_allocation: proposed.payer_allocation,
      resulting_commercial_state: proposed.commercial_state,
      sequence: decided.sequence,
      decided_at: decided.decided_at,
    };
  };
  /** What `within` gives: the queries of one element, here a dialog. */
  type Within = BoundFunctions<typeof queries>;
  const SHARE_FORBIDDEN = /\bagrees?\b|\bis charged\b|\bwill be charged\b/i;

  /** A change on a page of its own, read at the version `etag`. */
  function openChange(
    change: Record<string, unknown>,
    handlers: Record<string, Handler> = {},
    keys: readonly string[] = CHECKER,
    etag = '"s1"',
  ) {
    return open(
      { [readOf(change)]: () => json(200, change, { ETag: etag }), ...handlers },
      keys,
      `/order-terms-changes/${idOf(change)}`,
    );
  }
  async function approving(user: UserEvent) {
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    return within(await screen.findByRole('alertdialog'));
  }
  const consentGroup = (dialog: Within) =>
    dialog.queryByRole('group', { name: /How the consent was given/ });
  const whoField = (dialog: Within) => dialog.getByLabelText(/Who gave it/);
  const confirm = (user: UserEvent, dialog: Within) =>
    user.click(dialog.getByRole('button', { name: 'Yes, approve' }));
  /** The officer gives the consent: how, and who. */
  async function givesConsent(
    user: UserEvent,
    dialog: Within,
    how = 'On a phone call',
    who = 'The shop owner',
  ) {
    await user.click(dialog.getByRole('radio', { name: how }));
    await user.type(whoField(dialog), who);
  }

  describe('who pays what, payer by payer, before anyone decides', () => {
    // Break caught: a payer's share left unsaid (only a sentence of both amounts), a rise told as a fall, a payer said to be told whose share does not move, or a difference worked out by the page.
    it('says, for the sender and for the recipient, the amount now, the amount after, which way it goes and who is told', async () => {
      openChange(SENDER_RISE);
      expect(await screen.findByText('Goes now to')).toBeVisible();
      expect(factOf(K.shares.sender)).toHaveTextContent(
        'Goes up, from GH₵35.00 to GH₵80.00. Told when this is approved.',
      );
      expect(factOf(K.shares.recipient)).toHaveTextContent(
        'Stays at GH₵0.00. Not told: this share does not change.',
      );
      // The total is still the API's own difference.
      expect(factOf('Difference')).toHaveTextContent('GH₵45.00 more');
    });

    it('says the recipient’s share goes up and the sender’s stays, for the answer the API gave', async () => {
      openChange(RECIPIENT_RISE);
      expect(await screen.findByText('Goes now to')).toBeVisible();
      expect(factOf(K.shares.sender)).toHaveTextContent(
        'Stays at GH₵0.00. Not told: this share does not change.',
      );
      expect(factOf(K.shares.recipient)).toHaveTextContent(
        'Goes up, from GH₵35.00 to GH₵80.00. Told when this is approved.',
      );
    });

    it('says a share goes down, and that both are told when both move', async () => {
      openChange(SENDER_FALLS);
      expect(await screen.findByText('Goes now to')).toBeVisible();
      expect(factOf(K.shares.sender)).toHaveTextContent(
        'Goes down, from GH₵80.00 to GH₵35.00. Told when this is approved.',
      );
      expect(factOf('Difference')).toHaveTextContent('GH₵45.00 less');
    });

    it('says each share of a change that moves both', async () => {
      openChange(BOTH_RISE);
      expect(await screen.findByText('Goes now to')).toBeVisible();
      expect(factOf(K.shares.sender)).toHaveTextContent(
        'Goes up, from GH₵10.00 to GH₵30.00. Told when this is approved.',
      );
      expect(factOf(K.shares.recipient)).toHaveTextContent(
        'Goes up, from GH₵25.00 to GH₵50.00. Told when this is approved.',
      );
    });

    // Break caught: a route that keeps the price drawn as one that moves a share, or a payer of it said to be told.
    it('says every share of a route that keeps the price stays, and that nobody is told', async () => {
      openChange(ROUTE);
      expect(await screen.findByText('Goes now to')).toBeVisible();
      expect(factOf(K.shares.sender)).toHaveTextContent(
        'Stays at GH₵0.00. Not told: this share does not change.',
      );
      expect(factOf(K.shares.recipient)).toHaveTextContent(
        'Stays at GH₵35.00. Not told: this share does not change.',
      );
    });

    // Break caught: "told when this is approved" said of a change that has been decided, where what became of the notices is told by its own fact.
    it('says nothing of who will be told once a change is decided, and keeps the share it moved', async () => {
      const decided = approvedOf(SENDER_RISE);
      openChange(decided, {}, CHECKER, '"s2"');
      expect(await screen.findByText('What the approval did')).toBeVisible();
      expect(factOf(K.shares.sender)).toHaveTextContent('Goes up, from GH₵35.00 to GH₵80.00.');
      expect(factOf(K.shares.sender)).not.toHaveTextContent(/Told when this is approved/);
      expect(screen.queryByText(K.needs.sender)).toBeNull();
    });

    // Break caught: a proposed share worded as agreed to or charged before the decision.
    it('words a proposed share as proposed: nobody agrees to it and nobody is charged it before the decision', async () => {
      const { user } = openChange(SENDER_RISE);
      const dialog = await approving(user);
      expect(document.body.textContent).not.toMatch(SHARE_FORBIDDEN);
      expect(document.body.textContent).not.toMatch(FORBIDDEN);
      expect(dialog.getByText(K.decide.approveBody.REPRICE, { exact: false })).toBeVisible();
    });
  });

  describe('what a rise needs, said beside the change', () => {
    // Break caught: a rise of the sender's share that does not say the consent it needs, or a share that does not move said to need it.
    it.each([
      ['a rise of the sender’s share', SENDER_RISE, [K.needs.sender], [K.needs.recipient]],
      ['a rise of the recipient’s share', RECIPIENT_RISE, [K.needs.recipient], [K.needs.sender]],
      ['a rise of both shares', BOTH_RISE, [K.needs.sender, K.needs.recipient], []],
      ['a fall of the sender’s share', SENDER_FALLS, [], [K.needs.sender, K.needs.recipient]],
      ['a route that keeps the price', ROUTE, [], [K.needs.sender, K.needs.recipient]],
    ] as const)(
      'says what is needed for %s, and nothing for a share that does not go up',
      async (_why, change, said, notSaid) => {
        openChange(change);
        expect(await screen.findByText('Goes now to')).toBeVisible();
        for (const text of said) expect(screen.getByText(text)).toBeVisible();
        for (const text of notSaid) expect(screen.queryByText(text)).toBeNull();
      },
    );
  });

  describe('the sender’s consent, asked for only where the sender’s own share goes up', () => {
    // Break caught: a consent entry that is not asked for where the sender's share goes up, one with a channel or a name chosen for the officer (a default, the officer's own name), or one a browser fills in.
    it('asks for how it was given and who gave it, with nothing chosen and nothing filled in', async () => {
      const { user } = openChange(SENDER_RISE);
      const dialog = await approving(user);
      expect(await dialog.findByText(K.consent.title)).toBeVisible();
      expect(dialog.getByText(K.consent.lead('GH₵35.00', 'GH₵80.00'))).toBeVisible();
      const radios = dialog.getAllByRole<HTMLInputElement>('radio');
      expect(radios.map((radio) => radio.value)).toEqual(['PORTAL', 'PHONE', 'WHATSAPP', 'SMS']);
      expect(radios.map((radio) => radio.labels?.[0]?.textContent)).toEqual([
        'In the vendor’s app',
        'On a phone call',
        'On WhatsApp',
        'By text message',
      ]);
      expect(radios.some((radio) => radio.checked)).toBe(false);
      expect(whoField(dialog)).toHaveValue('');
      expect(whoField(dialog)).toHaveAttribute('autocomplete', 'off');
      expect(whoField(dialog)).toHaveAttribute('maxlength', '120');
      expect(sent(decisionOf(SENDER_RISE))).toHaveLength(0);
    });

    // Break caught: an approval sent with no consent, with half of one, or with a name of blanks: a share that grows recorded as agreed when nobody said how or who.
    it('does not send an approval until both parts are given, and says which is missing', async () => {
      const { user } = openChange(SENDER_RISE, {
        [decisionOf(SENDER_RISE)]: () => json(200, approvedOf(SENDER_RISE), { ETag: '"s2"' }),
      });
      const dialog = await approving(user);
      await confirm(user, dialog);
      expect(await dialog.findByText(K.consent.channelRequired)).toBeVisible();
      expect(dialog.getByText(K.consent.whoRequired)).toBeVisible();
      expect(sent(decisionOf(SENDER_RISE))).toHaveLength(0);

      // How, and no name: the name is still asked for.
      await user.click(dialog.getByRole('radio', { name: 'On WhatsApp' }));
      await confirm(user, dialog);
      expect(dialog.queryByText(K.consent.channelRequired)).toBeNull();
      expect(dialog.getByText(K.consent.whoRequired)).toBeVisible();
      expect(sent(decisionOf(SENDER_RISE))).toHaveLength(0);

      // A name of blanks is no name.
      await user.type(whoField(dialog), '   ');
      await confirm(user, dialog);
      expect(dialog.getByText(K.consent.whoRequired)).toBeVisible();
      expect(sent(decisionOf(SENDER_RISE))).toHaveLength(0);
    });

    // Break caught: a name asked for as a name and kept as a phone number (a number typed into who gave it is stored with the decision), or a refusal that repeats what was typed.
    it('refuses a telephone number written where the name of the person goes, and sends nothing', async () => {
      const { user } = openChange(SENDER_RISE);
      const dialog = await approving(user);
      await user.click(dialog.getByRole('radio', { name: 'On a phone call' }));
      await user.type(whoField(dialog), 'Kofi 024 123 4567');
      await confirm(user, dialog);
      expect(await dialog.findByText(K.consent.whoNumber)).toBeVisible();
      expect(sent(decisionOf(SENDER_RISE))).toHaveLength(0);
      expect(dialog.queryByText(/4567/)).toBeNull();
    });

    // Break caught: the consent sent as another member or in another shape, with the digest of other terms than the ones read, with a name that kept its blanks, or without the version the change was read at.
    it('sends the consent exactly as the contract names it, with the terms that were read, under the version and a key', async () => {
      const { user } = openChange(SENDER_RISE, {
        [decisionOf(SENDER_RISE)]: () => json(200, approvedOf(SENDER_RISE), { ETag: '"s2"' }),
      });
      const dialog = await approving(user);
      await givesConsent(user, dialog, 'On a phone call', '  The shop owner  ');
      await confirm(user, dialog);
      expect(await screen.findByText('The change of address was approved.')).toBeVisible();
      const request = sent(decisionOf(SENDER_RISE))[0];
      expect(request?.headers.get('If-Match')).toBe('"s1"');
      expect(request?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
      expect(await bodyOf(request)).toEqual({
        decision: 'APPROVE',
        reviewed_terms: SENDER_RISE.reviewed_terms,
        vendor_consent: { channel: 'PHONE', given_by: 'The shop owner' },
      });
    });

    // Break caught: a consent entry on a change of the day too (the entry is not for the address only), or a day that is told as an address in the question.
    it('asks for it for a change of the day, and tells the day in the question and not an address', async () => {
      const { user } = openChange(SENDER_RISE_DAY);
      const dialog = await approving(user);
      expect(consentGroup(dialog)).not.toBeNull();
      expect(dialog.getByText(new RegExp(K.decide.approveBodyDay.slice(0, 40)))).toBeVisible();
      expect(dialog.queryByText(/The order goes to the new address/)).toBeNull();
    });

    // Break caught: an entry asked for where the sender's share does not go up (the recipient's rise, a fall, a route), or a consent sent with such an approval.
    it.each([
      ['a rise of the recipient’s share only', RECIPIENT_RISE],
      ['a fall of the sender’s share', SENDER_FALLS],
      ['a route that keeps the price', ROUTE],
    ] as const)('asks for no consent for %s, and sends none', async (_why, change) => {
      const { user } = openChange(change, {
        [decisionOf(change)]: () => json(200, approvedOf(change), { ETag: '"s2"' }),
      });
      const dialog = await approving(user);
      expect(consentGroup(dialog)).toBeNull();
      expect(dialog.queryByLabelText(/Who gave it/)).toBeNull();
      await confirm(user, dialog);
      expect(await screen.findByText('The change of address was approved.')).toBeVisible();
      const body = await bodyOf(sent(decisionOf(change))[0]);
      expect(body).toEqual({ decision: 'APPROVE', reviewed_terms: change.reviewed_terms });
      expect(body).not.toHaveProperty('vendor_consent');
    });

    // Break caught: a consent asked for to reject a change, or sent with a rejection that the officer had begun to approve.
    it('asks for no consent to reject, and sends none even after one was typed and the approval was left', async () => {
      const { user } = openChange(SENDER_RISE, {
        [decisionOf(SENDER_RISE)]: () =>
          json(200, { ...SENDER_RISE, state: 'REJECTED' }, { ETag: '"s2"' }),
      });
      const approve = await approving(user);
      await givesConsent(user, approve);
      await user.click(approve.getByRole('button', { name: 'Cancel' }));
      await user.click(await screen.findByRole('button', { name: 'Reject' }));
      const reject = within(await screen.findByRole('alertdialog'));
      expect(consentGroup(reject)).toBeNull();
      await user.click(reject.getByRole('button', { name: 'Yes, reject' }));
      expect(await screen.findByText('The change of address was rejected.')).toBeVisible();
      expect(await bodyOf(sent(decisionOf(SENDER_RISE))[0])).toEqual({ decision: 'REJECT' });
    });

    // Break caught: a rejection held back until the sender's consent is entered (the consent is asked for to approve, and a change that cannot be approved must still be rejected), or sent with one.
    it('rejects a change that raises the sender’s share without asking for anything, and sends nothing but the decision', async () => {
      const { user } = openChange(SENDER_RISE, {
        [decisionOf(SENDER_RISE)]: () =>
          json(200, { ...SENDER_RISE, state: 'REJECTED' }, { ETag: '"s2"' }),
      });
      await user.click(await screen.findByRole('button', { name: 'Reject' }));
      const reject = within(await screen.findByRole('alertdialog'));
      await user.click(reject.getByRole('button', { name: 'Yes, reject' }));
      expect(await screen.findByText('The change of address was rejected.')).toBeVisible();
      expect(sent(decisionOf(SENDER_RISE))).toHaveLength(1);
      expect(await bodyOf(sent(decisionOf(SENDER_RISE))[0])).toEqual({ decision: 'REJECT' });
    });

    // Break caught: a consent kept when the officer thought better of it (the entry lost on Cancel and asked again from nothing is fine; one that is sent without being seen is not).
    it('keeps what was entered while the same terms are on the page, so that leaving the question and coming back loses nothing', async () => {
      const { user } = openChange(SENDER_RISE);
      const first = await approving(user);
      await givesConsent(user, first, 'By text message', 'Ama Boateng');
      await user.click(first.getByRole('button', { name: 'Cancel' }));
      const again = await approving(user);
      expect(again.getByRole('radio', { name: 'By text message' })).toBeChecked();
      expect(whoField(again)).toHaveValue('Ama Boateng');
    });
  });

  describe('a refusal that says what is missing', () => {
    // Break caught: a refusal for the sender's consent told as a stale record ("reload"), the entry not offered afterwards, or a consent sent that nobody typed.
    it('offers the entry after the API says the sender’s consent is needed, and says so in plain words', async () => {
      let posts = 0;
      const { user } = openChange(RECIPIENT_RISE, {
        [decisionOf(RECIPIENT_RISE)]: () => {
          posts += 1;
          return posts === 1
            ? refusal(409, 'STATE_CONFLICT', { rule: 'vendor_consent_required' })
            : json(200, approvedOf(RECIPIENT_RISE), { ETag: '"s2"' });
        },
      });
      const dialog = await approving(user);
      // The change does not raise the sender's share, so nothing is asked for yet.
      expect(consentGroup(dialog)).toBeNull();
      await confirm(user, dialog);
      expect(
        await dialog.findByText(
          'The sender’s consent is needed before the sender’s share goes up, so nothing was changed. Close this, record how it was given and who gave it, then approve again.',
        ),
      ).toBeVisible();
      expect(document.body.textContent).not.toMatch(/Diagnostic text/);
      await user.click(dialog.getByRole('button', { name: 'Cancel' }));
      // From now on the entry is on the approval, and nothing in it was chosen for the officer.
      const again = await approving(user);
      expect(consentGroup(again)).not.toBeNull();
      expect(again.getAllByRole('radio').some((radio) => (radio as HTMLInputElement).checked)).toBe(
        false,
      );
      await confirm(user, again);
      expect(await again.findByText(K.consent.channelRequired)).toBeVisible();
      expect(sent(decisionOf(RECIPIENT_RISE))).toHaveLength(1);
      await givesConsent(user, again, 'In the vendor’s app', 'Mr Owusu');
      await confirm(user, again);
      expect(await screen.findByText('The change of address was approved.')).toBeVisible();
      const [first, second] = sent(decisionOf(RECIPIENT_RISE));
      expect(await bodyOf(first)).not.toHaveProperty('vendor_consent');
      expect(await bodyOf(second)).toEqual({
        decision: 'APPROVE',
        reviewed_terms: RECIPIENT_RISE.reviewed_terms,
        vendor_consent: { channel: 'PORTAL', given_by: 'Mr Owusu' },
      });
    });

    // Break caught: the recipient's agreement taken for granted by the approval (an entry for it in the decision, a box the checker ticks), words that say a role or a key, or a link to a call page the session may not open.
    // The agreement is recorded by the officer who received it, on its own panel and not in the approval (the owner's decision 7 of 22 December 2026: a checker cannot make the acceptance they approve on).
    it('says the recipient’s own agreement is recorded on this page or on the parcel’s call page, gives the approval no entry for it, and links the call only to a session that may open it', async () => {
      const AGREEMENT =
        'The recipient’s own agreement to the new amount is not recorded yet, so nothing was changed. An officer who received it by phone or on WhatsApp records it on this page, or it is recorded on the parcel’s call page. Approve again once it is recorded, and not by the officer who recorded it.';
      const view = openChange(
        RECIPIENT_RISE,
        {
          [decisionOf(RECIPIENT_RISE)]: () =>
            refusal(409, 'STATE_CONFLICT', { rule: 'recipient_agreement_required' }),
        },
        [...CHECKER, 'dispatch.read'],
      );
      const dialog = await approving(view.user);
      await confirm(view.user, dialog);
      expect(await dialog.findByText(AGREEMENT)).toBeVisible();
      const link = dialog.getByRole('link', { name: K.agreement.open });
      expect(link).toHaveAttribute(
        'href',
        `/pre-dispatch-confirmation/${RECIPIENT_RISE.order_id as string}`,
      );
      // The approval gives no way to say it: no entry, no field, no box.
      expect(consentGroup(dialog)).toBeNull();
      expect(dialog.queryByRole('textbox', { name: /agree/i })).toBeNull();
      expect(sent(decisionOf(RECIPIENT_RISE))).toHaveLength(1);
      expect(document.body.textContent).not.toMatch(FORBIDDEN);
    });

    it('shows no link to the call to a session that may not open it', async () => {
      const { user } = openChange(RECIPIENT_RISE, {
        [decisionOf(RECIPIENT_RISE)]: () =>
          refusal(409, 'STATE_CONFLICT', { rule: 'recipient_agreement_required' }),
      });
      const dialog = await approving(user);
      await confirm(user, dialog);
      expect(
        await dialog.findByText(/recipient’s own agreement to the new amount is not recorded yet/),
      ).toBeVisible();
      expect(dialog.queryByRole('link', { name: K.agreement.open })).toBeNull();
    });

    // Break caught: an approval drawn as done, or a role or a key named, when the maker of a change is its checker.
    it('tells in plain words of the capability that a different officer decides a change the account asked for, and keeps the entry', async () => {
      const { user } = openChange(SENDER_RISE, {
        [decisionOf(SENDER_RISE)]: () => refusal(422, 'SELF_APPROVAL_FORBIDDEN'),
      });
      const dialog = await approving(user);
      await givesConsent(user, dialog);
      await confirm(user, dialog);
      expect(
        await dialog.findByText('A different officer decides a change you asked for.'),
      ).toBeVisible();
      expect(screen.queryByText('The change of address was approved.')).toBeNull();
      expect(document.body.textContent).not.toMatch(FORBIDDEN);
      expect(document.body.textContent).not.toMatch(/Platform Admin|Senior Ops|pricing\./);
      // It was sent as the officer entered it: the page does not decide who the maker is.
      expect(await bodyOf(sent(decisionOf(SENDER_RISE))[0])).toMatchObject({
        vendor_consent: { channel: 'PHONE', given_by: 'The shop owner' },
      });
    });
  });

  describe('a lost answer', () => {
    // Break caught: a retry that is a second act (another key, another version, a body that lost the consent or the digest), or a lost answer that cannot be settled.
    it('is sent again as it was: the same key, the same version and the same body, consent included', async () => {
      let posts = 0;
      const { user } = openChange(SENDER_RISE, {
        [decisionOf(SENDER_RISE)]: () => {
          posts += 1;
          return posts === 1
            ? Promise.reject(new TypeError('Failed to fetch'))
            : json(200, approvedOf(SENDER_RISE), { ETag: '"s2"' });
        },
      });
      const dialog = await approving(user);
      await givesConsent(user, dialog);
      await confirm(user, dialog);
      expect(await dialog.findByText(/We could not confirm whether this was done/)).toBeVisible();
      // The form cannot be changed while the outcome is in doubt.
      await user.click(dialog.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('The change of address was approved.')).toBeVisible();
      const [first, second] = sent(decisionOf(SENDER_RISE));
      expect(sent(decisionOf(SENDER_RISE))).toHaveLength(2);
      expect(second?.headers.get('Idempotency-Key')).toBe(first?.headers.get('Idempotency-Key'));
      expect(second?.headers.get('If-Match')).toBe(first?.headers.get('If-Match'));
      expect(await bodyOf(second)).toEqual(await bodyOf(first));
      expect(await bodyOf(second)).toEqual({
        decision: 'APPROVE',
        reviewed_terms: SENDER_RISE.reviewed_terms,
        vendor_consent: { channel: 'PHONE', given_by: 'The shop owner' },
      });
    });
  });

  describe('a consent belongs to the terms it was given for', () => {
    /** The same change read again with other terms: the sender's share goes up further, so its digest and its version are other ones. */
    const OTHER_TERMS = termsChangeWithShares(
      RECIPIENT_RISE,
      { ...none, sender_minor: 3500 },
      { ...none, sender_minor: 9000 },
    );

    // Break caught: a consent typed for one set of terms and sent with the digest of another (the sender is recorded as having agreed to an amount nobody told them), or the new terms not shown beside the earlier ones.
    it('is cleared when the change is read again with other terms, which are shown beside the earlier ones, and asked for again', async () => {
      let reads = 0;
      let posts = 0;
      const { user } = open(
        {
          [readOf(SENDER_RISE)]: () => {
            reads += 1;
            return reads === 1
              ? json(200, SENDER_RISE, { ETag: '"s1"' })
              : json(200, { ...OTHER_TERMS, id: idOf(SENDER_RISE) }, { ETag: '"s2"' });
          },
          [decisionOf(SENDER_RISE)]: () => {
            posts += 1;
            return posts === 1
              ? refusal(409, 'STATE_CONFLICT', { rule: 'stale' })
              : json(200, approvedOf({ ...OTHER_TERMS, id: idOf(SENDER_RISE) }), { ETag: '"s3"' });
          },
        },
        CHECKER,
        `/order-terms-changes/${idOf(SENDER_RISE)}`,
      );
      const dialog = await approving(user);
      await givesConsent(user, dialog, 'On a phone call', 'The shop owner');
      await confirm(user, dialog);
      expect(await dialog.findByText(/decided or changed after you opened it/)).toBeVisible();
      await user.click(dialog.getByRole('button', { name: 'Reload the record' }));

      // The terms now, and the earlier ones beside them.
      await waitFor(() => {
        expect(factOf('Price after')).toHaveTextContent('GH₵90.00');
      });
      expect(factOf(K.shares.sender)).toHaveTextContent('Goes up, from GH₵35.00 to GH₵90.00.');
      const earlier = screen.getByRole('heading', { name: K.earlier.title });
      expect(earlier).toBeVisible();
      expect(screen.getByText(K.earlier.lead)).toBeVisible();
      // The earlier terms are the ones that were read first (GH₵80.00 after), beside the ones now (GH₵90.00).
      const panel = earlier.closest<HTMLElement>('[data-variant]');
      if (panel === null) throw new Error('The earlier terms are in a panel');
      const before = within(panel);
      expect(before.getByText('Price after').nextElementSibling).toHaveTextContent('GH₵80.00');
      expect(factOf('Price after')).toHaveTextContent('GH₵90.00');

      // What was entered for the earlier terms is gone, and is asked for again.
      const again = await approving(user);
      expect(await again.findByText(K.consent.cleared)).toBeVisible();
      expect(again.getAllByRole('radio').some((radio) => (radio as HTMLInputElement).checked)).toBe(
        false,
      );
      expect(whoField(again)).toHaveValue('');
      await confirm(user, again);
      expect(sent(decisionOf(SENDER_RISE))).toHaveLength(1);

      // The consent of the new terms goes with the new terms: the digest and the version of the read that was made last.
      await givesConsent(user, again, 'On WhatsApp', 'Mrs Addo');
      await confirm(user, again);
      expect(await screen.findByText('The change of address was approved.')).toBeVisible();
      const second = sent(decisionOf(SENDER_RISE))[1];
      expect(second?.headers.get('If-Match')).toBe('"s2"');
      expect(await bodyOf(second)).toEqual({
        decision: 'APPROVE',
        reviewed_terms: OTHER_TERMS.reviewed_terms,
        vendor_consent: { channel: 'WHATSAPP', given_by: 'Mrs Addo' },
      });
      expect(OTHER_TERMS.reviewed_terms).not.toBe(SENDER_RISE.reviewed_terms);
    });

    // Break caught: a change read again under an open question that leaves the consent typed for the earlier terms in the question, to be sent with the new ones.
    it('is cleared in an open question when the change is read again under it, and is never sent with the new terms', async () => {
      let reads = 0;
      const { user, queryClient } = open(
        {
          [readOf(SENDER_RISE)]: () => {
            reads += 1;
            return reads === 1
              ? json(200, SENDER_RISE, { ETag: '"s1"' })
              : json(200, { ...OTHER_TERMS, id: idOf(SENDER_RISE) }, { ETag: '"s2"' });
          },
          [decisionOf(SENDER_RISE)]: () =>
            json(200, approvedOf({ ...OTHER_TERMS, id: idOf(SENDER_RISE) }), { ETag: '"s3"' }),
        },
        CHECKER,
        `/order-terms-changes/${idOf(SENDER_RISE)}`,
      );
      const dialog = await approving(user);
      await givesConsent(user, dialog, 'On a phone call', 'The shop owner');
      await act(async () => {
        await queryClient.refetchQueries({
          queryKey: ['hub-orders', 'terms-change', idOf(SENDER_RISE)],
        });
      });
      // The terms moved under the question: what was typed for the earlier ones is no longer there, and cannot be sent.
      expect(await dialog.findByText(K.consent.cleared)).toBeVisible();
      expect(whoField(dialog)).toHaveValue('');
      await confirm(user, dialog);
      expect(sent(decisionOf(SENDER_RISE))).toHaveLength(0);
      expect(await dialog.findByText(K.consent.channelRequired)).toBeVisible();
      await givesConsent(user, dialog, 'By text message', 'Kwabena');
      await confirm(user, dialog);
      expect(await screen.findByText('The change of address was approved.')).toBeVisible();
      expect(await bodyOf(sent(decisionOf(SENDER_RISE))[0])).toEqual({
        decision: 'APPROVE',
        reviewed_terms: OTHER_TERMS.reviewed_terms,
        vendor_consent: { channel: 'SMS', given_by: 'Kwabena' },
      });
    });

    // Break caught: a change whose terms moved that tells the officer to reload (which shows the same request) and keeps the consent for it; the rule that says the request is out of date clears it and says to ask again.
    it.each([
      [
        'terms_changed',
        /Reject this request and ask for it again, so that the new terms are looked at\./,
      ],
      [
        'configuration_moved',
        /Reload and approve again\. If it is refused again, reject this request/,
      ],
    ])(
      'clears the consent when the API says the terms moved (%s), says so, and asks for it again',
      async (rule, words) => {
        const { user } = openChange(SENDER_RISE, {
          [decisionOf(SENDER_RISE)]: () => refusal(409, 'STATE_CONFLICT', { rule }),
        });
        const dialog = await approving(user);
        await givesConsent(user, dialog);
        await confirm(user, dialog);
        expect(await dialog.findByText(words)).toBeVisible();
        expect(await dialog.findByText(K.consent.cleared)).toBeVisible();
        expect(whoField(dialog)).toHaveValue('');
        await user.click(dialog.getByRole('button', { name: 'Cancel' }));
        const again = await approving(user);
        expect(
          again.getAllByRole('radio').some((radio) => (radio as HTMLInputElement).checked),
        ).toBe(false);
        expect(whoField(again)).toHaveValue('');
        await confirm(user, again);
        expect(sent(decisionOf(SENDER_RISE))).toHaveLength(1);
      },
    );

    // Break caught: a change decided by someone else offered for a decision again with the consent of the one that was typed.
    it('is gone when another officer decided the change meanwhile: it is shown as decided, with no act', async () => {
      let reads = 0;
      const { user } = open(
        {
          [readOf(SENDER_RISE)]: () => {
            reads += 1;
            return reads === 1
              ? json(200, SENDER_RISE, { ETag: '"s1"' })
              : json(200, approvedOf(SENDER_RISE), { ETag: '"s2"' });
          },
          [decisionOf(SENDER_RISE)]: () =>
            refusal(409, 'STATE_CONFLICT', { rule: 'already_decided' }),
        },
        CHECKER,
        `/order-terms-changes/${idOf(SENDER_RISE)}`,
      );
      const dialog = await approving(user);
      await givesConsent(user, dialog);
      await confirm(user, dialog);
      expect(await dialog.findByText(/decided or changed after you opened it/)).toBeVisible();
      await user.click(dialog.getByRole('button', { name: 'Reload the record' }));
      expect(await screen.findByText('What the approval did')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
      expect(sent(decisionOf(SENDER_RISE))).toHaveLength(1);
    });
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

/**
 * **What the decision rests on, beside the change** (Batch 14, item 06). The first promise, the last day a new day can be agreed, the draft that holds the parcel and what the approval would find of the
 * recipient's agreement now come with the one read of the change that waits, as the API told them (`decision_facts`); the page works out none of them, fetches nothing for each row, says where they were not
 * given and reads the change again (and the facts with it) after a refusal as stale. **The real read** is `terms-change-reprice-read` (captured from the API); each other state of the agreement is that read
 * with only `recipient_agreement` changed, and says so.
 */
describe('what the decision rests on, beside the change', () => {
  const WAITING = captured('terms-change-reprice-read');
  const WID = WAITING.id as string;
  const WREAD = `GET /order-terms-changes/${WID}`;
  const WDECIDE = `POST /order-terms-changes/${WID}/decision`;
  const D = ORDERS_WORDS.terms.decisionFacts;
  const FACTS = WAITING.decision_facts as Record<string, unknown>;
  const day = (text: string): string => serviceDateText(text);
  /** The real read, with the recipient's agreement told another way: a SYNTHETIC variation, of that member alone. */
  const told = (agreement: Record<string, unknown>) => ({
    ...WAITING,
    decision_facts: { ...FACTS, recipient_agreement: agreement },
  });
  const at = () => ({ path: `/order-terms-changes/${WID}` });

  it('tells the first promise, the last day for a new day, the draft and the agreement beside the change, from the real read', async () => {
    open({ [WREAD]: () => json(200, WAITING, { ETag: '"w1"' }) }, CHECKER, at().path);
    expect(await screen.findByRole('heading', { name: D.title })).toBeVisible();
    expect(factOf(D.firstPromise)).toHaveTextContent(day(FACTS.original_promise as string));
    expect(factOf(D.lastNewDay)).toHaveTextContent(day(FACTS.last_new_day as string));
    expect(factOf(D.draft)).toHaveTextContent(D.noDraft);
    // No call is behind this change and the recipient's share rises: the approval asks for the agreement whatever the change is behind (contract 5.208.0), and none is recorded, so the page says so and what to do.
    expect(factOf(D.agreement)).toHaveTextContent(D.agreementIs.MISSING);
    expect(factOf(D.next)).toHaveTextContent(D.nextStep.MISSING);
    // The general sentence, which could not tell whether the agreement was recorded, is not said where the API told.
    expect(screen.queryByText(ORDERS_WORDS.terms.needs.recipient)).toBeNull();
    expect(screen.queryByText(ORDERS_WORDS.terms.notShown.lead)).toBeNull();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
    // The facts name no number, no name and no address.
    expect(document.body.textContent).not.toMatch(/\+233|0\d{9}/);
  });

  it.each([
    [
      'given by the recipient',
      {
        state: 'GIVEN',
        agreed_by: 'RECIPIENT',
        amount_due: { amount_minor: 8000, currency: 'GHS' },
        service_date: '2026-12-22',
      },
      D.agreementIs.GIVEN(D.by.RECIPIENT, 'GH₵80.00', day('2026-12-22')),
      D.nextStep.GIVEN,
    ],
    [
      'spoken by a receiver alone',
      {
        state: 'SPOKEN_BY_RECEIVER',
        agreed_by: 'DESIGNATED_RECEIVER',
        amount_due: { amount_minor: 8000, currency: 'GHS' },
        service_date: '2026-12-22',
      },
      D.agreementIs.SPOKEN_BY_RECEIVER('GH₵80.00', day('2026-12-22')),
      D.nextStep.SPOKEN_BY_RECEIVER,
    ],
    [
      'a receiver\u2019s proposal with no amount recorded',
      { state: 'SPOKEN_BY_RECEIVER', agreed_by: 'DESIGNATED_RECEIVER', service_date: '2026-12-22' },
      D.agreementIs.SPOKEN_BY_RECEIVER(undefined, day('2026-12-22')),
      D.nextStep.SPOKEN_BY_RECEIVER,
    ],
    [
      'a price the recipient refused',
      { state: 'PRICE_REFUSED' },
      D.agreementIs.PRICE_REFUSED,
      D.nextStep.PRICE_REFUSED,
    ],
    ['declined', { state: 'DECLINED' }, D.agreementIs.DECLINED, D.nextStep.DECLINED],
    ['missing', { state: 'MISSING' }, D.agreementIs.MISSING, D.nextStep.MISSING],
    ['not needed', { state: 'NOT_NEEDED' }, D.agreementIs.NOT_NEEDED, D.nextStep.NOT_NEEDED],
  ])(
    'tells the agreement as %s, and what it needs next',
    async (_name, agreement, agreementText, nextText) => {
      open({ [WREAD]: () => json(200, told(agreement), { ETag: '"w1"' }) }, CHECKER, at().path);
      expect(await screen.findByRole('heading', { name: D.title })).toBeVisible();
      expect(factOf(D.agreement)).toHaveTextContent(agreementText);
      expect(factOf(D.next)).toHaveTextContent(nextText);
    },
  );

  // Break caught (Batch 14's repairs, C): a receiver told as if quoted a price nobody recorded, the words of "not recorded" standing where "no amount was ever told" is the fact.
  it('does not imply that a receiver was quoted an amount when none was recorded', async () => {
    open(
      {
        [WREAD]: () =>
          json(
            200,
            told({
              state: 'SPOKEN_BY_RECEIVER',
              agreed_by: 'DESIGNATED_RECEIVER',
              service_date: '2026-12-22',
            }),
            { ETag: '"w1"' },
          ),
      },
      CHECKER,
      at().path,
    );
    expect(await screen.findByRole('heading', { name: D.title })).toBeVisible();
    expect(factOf(D.agreement)).toHaveTextContent(/No amount was recorded/);
    expect(factOf(D.agreement)).not.toHaveTextContent(/GH₵|was told/);
  });

  // The words of each state say what the approval will do: refused for every state in which no agreement of the recipient stands where one is asked, and not refused where one stands or none is asked. (The route case of
  // the database holds that the state is the approval's own answer.)
  it.each([
    ['NOT_NEEDED', false],
    ['GIVEN', false],
    ['PRICE_REFUSED', true],
    ['DECLINED', true],
    ['SPOKEN_BY_RECEIVER', true],
    ['MISSING', true],
  ] as const)('tells the next step of %s as refused: %s', (state, refused) => {
    expect(D.nextStep[state].includes('will be refused')).toBe(refused);
  });

  // Break caught (Batch 14's repairs, C): every last day that could not be worked out told as the hub having set no window.
  it.each([
    ['WINDOW_UNSET', D.lastNewDayUnknown.WINDOW_UNSET],
    ['WINDOW_INVALID', D.lastNewDayUnknown.WINDOW_INVALID],
    ['NO_PROMISE', D.lastNewDayUnknown.NO_PROMISE],
  ])('tells a last day that cannot be told by its reason: %s', async (reason, text) => {
    open(
      {
        [WREAD]: () =>
          json(
            200,
            {
              ...WAITING,
              decision_facts: { ...FACTS, last_new_day: null, last_new_day_unknown: reason },
            },
            { ETag: '"w1"' },
          ),
      },
      CHECKER,
      at().path,
    );
    expect(await screen.findByRole('heading', { name: D.title })).toBeVisible();
    expect(factOf(D.lastNewDay)).toHaveTextContent(text);
    if (reason !== 'WINDOW_UNSET')
      expect(factOf(D.lastNewDay)).not.toHaveTextContent(/set no window/);
  });

  // Break caught: a facts block drawn from nothing, a guess in its place, or a decision offered with no way to read the facts again.
  it('says that the facts could not be read where the API gave none, guesses none, and reads the change again', async () => {
    let reads = 0;
    const { user } = open(
      {
        [WREAD]: () => {
          reads += 1;
          // The first read is the change without its facts (a read that could not make them); the second has them.
          return reads === 1
            ? json(200, { ...WAITING, decision_facts: undefined }, { ETag: '"w1"' })
            : json(200, WAITING, { ETag: '"w2"' });
        },
      },
      CHECKER,
      at().path,
    );
    expect(await screen.findByText(ORDERS_WORDS.terms.notShown.lead)).toBeVisible();
    expect(screen.queryByRole('heading', { name: D.title })).toBeNull();
    expect(screen.queryByText(D.noDraft)).toBeNull();
    // The general sentence about the recipient's agreement is the one said when the page could not be told.
    expect(screen.getByText(ORDERS_WORDS.terms.needs.recipient)).toBeVisible();
    await user.click(screen.getByRole('button', { name: ORDERS_WORDS.terms.notShown.readAgain }));
    expect(await screen.findByRole('heading', { name: D.title })).toBeVisible();
    expect(reads).toBe(2);
  });

  // Break caught: the facts shown to a reader who may not decide as if they could, or the call offered to one who cannot read it.
  it('tells the facts to a reader who may not decide, with no act and no way to the call they cannot open', async () => {
    open({ [WREAD]: () => json(200, WAITING, { ETag: '"w1"' }) }, ASKER, at().path);
    expect(await screen.findByRole('heading', { name: D.title })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByText(ORDERS_WORDS.terms.mayNotDecide)).toBeVisible();
    expect(screen.queryByRole('link', { name: ORDERS_WORDS.terms.notShown.openCall })).toBeNull();
    expect(screen.getByRole('link', { name: ORDERS_WORDS.terms.notShown.openOrder })).toBeVisible();
  });

  // Break caught: the facts of the change as it was when the checker opened it, kept after the agreement moved: a refusal as stale reads the change again, and the facts with it.
  it('shows the facts of the change as it is read again after a decision is refused as stale', async () => {
    let reads = 0;
    const { user } = open(
      {
        [WREAD]: () => {
          reads += 1;
          return reads === 1
            ? json(200, told({ state: 'MISSING' }), { ETag: '"w1"' })
            : json(
                200,
                told({
                  state: 'GIVEN',
                  agreed_by: 'RECIPIENT',
                  amount_due: { amount_minor: 8000, currency: 'GHS' },
                  service_date: '2026-12-22',
                }),
                { ETag: '"w2"' },
              );
        },
        [WDECIDE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'stale' }),
      },
      CHECKER,
      at().path,
    );
    expect(await screen.findByRole('heading', { name: D.title })).toBeVisible();
    expect(factOf(D.agreement)).toHaveTextContent(D.agreementIs.MISSING);
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Yes, approve' }));
    expect(await dialog.findByText(/decided or changed after you opened it/)).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(factOf(D.agreement)).toHaveTextContent(/agreed to pay/);
    });
    expect(factOf(D.next)).toHaveTextContent(D.nextStep.GIVEN);
  });
});

/**
 * **The recipient's agreement, recorded by the officer who received it** (the owner's decisions 1 and 7 of 22 December 2026; contract 5.208.0; `recordOrderTermsAgreement`). Beside the facts of a change that waits and
 * raises the recipient's own share, an officer who holds the key that asks for a repricing records what the recipient agreed to pay: **how they received it is asked of them with nothing chosen** and is sent as it was (a
 * message on WhatsApp is never a phone call), **the amount is the one the API proposed** (the page works out none), and it is sent on the version of the change that was read, under a key, after a confirmation. It
 * is financial consent and nothing else. The answers are the real ones: `terms-change-reprice-read` (the change that waits, with the agreement missing) and `terms-change-reprice-recorded` (the answer of the recording),
 * captured from the API; every other state below is the real read with only the agreement changed, and says so.
 */
describe('the recipient’s agreement, recorded by the officer who received it', () => {
  const WAITING = captured('terms-change-reprice-read');
  const RECORDED = captured('terms-change-reprice-recorded');
  const WID = WAITING.id as string;
  const WREAD = `GET /order-terms-changes/${WID}`;
  const WRECORD = `POST /order-terms-changes/${WID}/recipient-agreement`;
  const R = ORDERS_WORDS.terms.record;
  const D = ORDERS_WORDS.terms.decisionFacts;
  const MAKER = ['hub.read', 'pricing.correction.create', 'pricing.reprice.request'];
  const at = `/order-terms-changes/${WID}`;
  const FACTS = WAITING.decision_facts as Record<string, unknown>;
  /** The real read, with the recipient's agreement told another way: a SYNTHETIC variation, of that member alone. */
  const told = (agreement: Record<string, unknown>) => ({
    ...WAITING,
    decision_facts: { ...FACTS, recipient_agreement: agreement },
  });
  const AFTER = (WAITING.proposed as { payer_allocation: { recipient_minor: number } })
    .payer_allocation.recipient_minor;
  const radios = () => screen.getAllByRole<HTMLInputElement>('radio');
  const openIt = (handlers: Record<string, Handler> = {}, keys: readonly string[] = MAKER) =>
    open({ [WREAD]: () => json(200, WAITING, { ETag: '"w1"' }), ...handlers }, keys, at);
  async function recording(user: UserEvent, how: string) {
    await user.click(await screen.findByRole('radio', { name: how }));
    await user.click(screen.getByRole('button', { name: R.act }));
    return within(await screen.findByRole('alertdialog'));
  }

  // Break caught: a channel chosen for the officer (a default, the first of the list), or a record offered to an officer who may not ask for a repricing.
  it('offers the record beside the facts to the officer who may ask for a repricing, with nothing chosen for them', async () => {
    openIt();
    expect(await screen.findByRole('heading', { name: R.title })).toBeVisible();
    expect(screen.getByText(R.lead('GH₵35.00', 'GH₵80.00'))).toBeVisible();
    expect(radios().map((radio) => radio.labels?.[0]?.textContent)).toEqual([
      R.channels.PHONE_CALL,
      R.channels.WHATSAPP,
    ]);
    expect(radios().some((radio) => radio.checked)).toBe(false);
    // The facts say the agreement is missing and where it is recorded.
    expect(factOf(D.agreement)).toHaveTextContent(D.agreementIs.MISSING);
    expect(sent(WRECORD)).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(FORBIDDEN);
  });

  // Break caught: an officer who may only read, or decide, drawn a record they cannot make (it would be drawn and then refused).
  it('offers nothing to an officer who may not ask for a repricing', async () => {
    openIt({}, CHECKER);
    expect(await screen.findByRole('heading', { name: D.title })).toBeVisible();
    expect(screen.queryByRole('heading', { name: R.title })).toBeNull();
    expect(screen.queryByRole('button', { name: R.act })).toBeNull();
  });

  // Break caught: a record drawn where it is of no use: an agreement that stands already (a call's or an officer's), none asked for, a change that is decided, or facts the API did not give (nothing is guessed).
  it.each([
    [
      'the agreement stands (a call’s)',
      told({
        state: 'GIVEN',
        agreed_by: 'RECIPIENT',
        amount_due: { amount_minor: AFTER, currency: 'GHS' },
        service_date: '2026-12-22',
      }),
    ],
    ['none is asked for', told({ state: 'NOT_NEEDED' })],
    ['the change is decided', { ...WAITING, state: 'REJECTED', decision_facts: undefined }],
    ['the API gave no facts', { ...WAITING, decision_facts: undefined }],
  ])('offers no record where %s', async (_name, change) => {
    openIt({ [WREAD]: () => json(200, change, { ETag: '"w1"' }) });
    await screen
      .findByRole('link', { name: ORDERS_WORDS.terms.notShown.openOrder })
      .catch(() => undefined);
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: /Loading/ })).toBeNull();
    });
    expect(screen.queryByRole('heading', { name: R.title })).toBeNull();
    expect(screen.queryByRole('button', { name: R.act })).toBeNull();
  });

  // Break caught: a record sent without saying how it was received, or the channel left to a default.
  it('asks how it was received before it asks to confirm, and sends nothing until it is said', async () => {
    const { user } = openIt();
    await user.click(await screen.findByRole('button', { name: R.act }));
    expect(await screen.findByText(R.channelRequired)).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(sent(WRECORD)).toHaveLength(0);
  });

  // Break caught: a message on WhatsApp sent as a phone call (or the reverse), an amount the page worked out or typed, a record sent without the version read or without a key, or one sent without a confirmation.
  it.each([
    ['PHONE_CALL', R.channels.PHONE_CALL, R.how.PHONE_CALL],
    ['WHATSAPP', R.channels.WHATSAPP, R.how.WHATSAPP],
  ] as const)(
    'confirms, then sends %s as it was, with the amount the API proposed, on the version read and under a key, and says it was recorded',
    async (channel, label, how) => {
      let reads = 0;
      const { user } = openIt({
        [WREAD]: () => {
          reads += 1;
          return reads === 1
            ? json(200, WAITING, { ETag: '"w1"' })
            : json(200, RECORDED, { ETag: '"w2"' });
        },
        [WRECORD]: () => json(201, RECORDED, { ETag: '"w2"' }),
      });
      const dialog = await recording(user, label);
      // The consequence says what is being recorded, by what, and that it is kept with the officer's name.
      expect(dialog.getByText(R.confirmBody('GH₵80.00', how))).toBeVisible();
      expect(sent(WRECORD)).toHaveLength(0);
      await user.click(dialog.getByRole('button', { name: R.confirmYes }));
      expect(await screen.findByText(R.done)).toBeVisible();
      const request = sent(WRECORD)[0];
      expect(request?.headers.get('If-Match')).toBe('"w1"');
      expect(request?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
      expect(await bodyOf(request)).toEqual({
        channel,
        recipient_amount: { amount_minor: AFTER, currency: 'GHS' },
      });
      // The change is read again: the record is among the facts, and the panel that records it is gone.
      await waitFor(() => {
        expect(reads).toBe(2);
      });
      await waitFor(() => {
        expect(screen.queryByRole('heading', { name: R.title })).toBeNull();
      });
      expect(factOf(D.recordedLabel)).toBeVisible();
    },
  );

  // Break caught: the record told as a call's agreement (no mention of how or by whom).
  it('tells how the agreement an officer recorded was received, who recorded it and when', async () => {
    openIt({ [WREAD]: () => json(200, RECORDED, { ETag: '"w2"' }) });
    expect(await screen.findByRole('heading', { name: D.title })).toBeVisible();
    const recorded = (
      RECORDED.decision_facts as {
        recipient_agreement: {
          recorded: {
            channel: 'PHONE_CALL' | 'WHATSAPP';
            recorded_by_name: string;
            recorded_at: string;
          };
        };
      }
    ).recipient_agreement.recorded;
    expect(factOf(D.recordedLabel)).toHaveTextContent(
      D.recordedAs(
        D.recordedHow[recorded.channel],
        recorded.recorded_by_name,
        formatInstant(recorded.recorded_at) ?? '',
      ),
    );
    expect(factOf(D.agreement)).toHaveTextContent(/agreed to pay/);
  });

  // Break caught: a call's agreement told as a record made by an officer, with a way, a person and a time it does not have.
  it('tells a call’s agreement with none of it', async () => {
    openIt({
      [WREAD]: () =>
        json(
          200,
          told({
            state: 'GIVEN',
            agreed_by: 'RECIPIENT',
            amount_due: { amount_minor: AFTER, currency: 'GHS' },
            service_date: '2026-12-22',
          }),
          { ETag: '"w1"' },
        ),
    });
    expect(await screen.findByRole('heading', { name: D.title })).toBeVisible();
    expect(factOf(D.agreement)).toHaveTextContent(/agreed to pay/);
    expect(screen.queryByText(D.recordedLabel)).toBeNull();
  });

  // Break caught: a refusal of the record told as a generic failure, or as a record that was made: each says what is true and what to do.
  it.each([
    [
      'agreement_recorded',
      /An agreement is already recorded for this change\. Read it again to see it/,
    ],
    [
      'agreement_not_needed',
      /does not raise what the recipient pays, so there is no agreement to record/,
    ],
    ['stale', /decided or changed after you opened it/],
  ])('tells the refusal %s in its words, and records nothing', async (rule, words) => {
    const { user } = openIt({
      [WRECORD]: () => refusal(409, 'STATE_CONFLICT', { rule }),
    });
    const dialog = await recording(user, R.channels.WHATSAPP);
    await user.click(dialog.getByRole('button', { name: R.confirmYes }));
    expect(await dialog.findByText(words)).toBeVisible();
    expect(screen.queryByText(R.done)).toBeNull();
    expect(sent(WRECORD)).toHaveLength(1);
  });

  // Break caught: the officer who recorded the agreement offered the decision in words that say nothing of why another officer decides (the API refuses it).
  it('tells the officer who recorded the agreement, whose approval is refused, that a different officer decides', async () => {
    const { user } = open(
      {
        [WREAD]: () => json(200, RECORDED, { ETag: '"w2"' }),
        [`POST /order-terms-changes/${WID}/decision`]: () =>
          refusal(403, 'SELF_APPROVAL_FORBIDDEN', { rule: 'agreement_self_recorded' }),
      },
      [...CHECKER, 'pricing.reprice.request'],
      at,
    );
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Yes, approve' }));
    expect(
      await dialog.findByText(/You recorded the recipient’s agreement this change rests on/),
    ).toBeVisible();
  });
});
