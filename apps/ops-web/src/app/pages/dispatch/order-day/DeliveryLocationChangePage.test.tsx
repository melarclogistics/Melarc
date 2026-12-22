import { screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  ORDER_CODE_OF_THE_TESTS,
  orderRead,
  SIMILAR_ORDER,
  SIMILAR_ORDER_CODE,
} from '../../../../test-support/commitment-fixture';
import {
  accepted,
  appliedByRule,
  declined,
  exactSameDayAgreement,
  LOCATION_ATTEMPT_ID,
  LOCATION_ETAG,
  LOCATION_ETAG_LATER,
  LOCATION_ORDER_ID,
  LOCATION_ORDER_KEYS,
  LOCATION_READ_KEYS,
  LOCATION_WORK_KEYS,
  locationApi,
  locationChange,
  locationDecided,
  locationRead,
  place,
  REQUEST_A,
  REQUEST_B,
  REQUEST_C,
} from '../../../../test-support/location-fixture';
import {
  installFakeApi,
  requestsTo,
  type FakeApi,
  type Handler,
} from '../../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../../test-support/interface-states';
import { renderApp } from '../../../../test-support/render-app';
import { refusal } from '../../../../test-support/staff-api';
import { orderKey } from '../../../../platform/hub-orders/use-orders-queries';
import {
  confirmationQueueKey,
  confirmationRecordKey,
  heldParcelsKey,
} from '../../../../platform/dispatch/use-confirmation-queries';
import { poolKey, runListKey } from '../../../../platform/dispatch/use-planning-queries';
import { runKey } from '../../../../platform/dispatch/use-run-queries';

/**
 * `/orders/{id}/delivery-location-change` (`listDeliveryLocationChanges` and `decideDeliveryLocationChange`; SLICE-002, E5, R7): a record page of the requests to change an order's place. It reads what was
 * recorded, says plainly what it does not show, and **decides nothing**: the places side by side, who asked and who recorded it, what the call agreed (a route nobody said anything about is "not said", never
 * "yes"), what the system applied by rule and what waits for an officer, and, to a session that holds the key of the calls, the two acts on the newest request that waits. The acts take the `ETag` of the list as
 * `If-Match` and a key, a lost answer is sent again as it was, a refusal says what to do next, and every read that shows the parcel is told that it moved.
 */
const PATH = `/orders/${LOCATION_ORDER_ID}/delivery-location-change`;
const LIST = `GET ${PATH}`;
const ORDER_READ = `GET /orders/${LOCATION_ORDER_ID}`;
const DECIDE = `PUT ${PATH}`;
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  items: Parameters<typeof locationRead>[0] = [locationChange()],
  keys: readonly string[] = LOCATION_WORK_KEYS,
  handlers: Record<string, Handler> = {},
  path = PATH,
) {
  api = installFakeApi(locationApi(keys, { [LIST]: () => locationRead(items), ...handlers }));
  return renderApp(path);
}

const sent = (route: string) =>
  api.requests.filter(
    (request) =>
      `${request.method} ${new URL(request.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );
const bodyOf = async (route: string, index = -1): Promise<unknown> =>
  (await sent(route).at(index)?.clone().json()) as unknown;
const page = async (): Promise<void> => {
  await screen.findByRole('heading', { level: 1, name: 'Requests to change the place' });
};
/** The value beside a label of a list of facts, found by the label (the nth one when a label is on several requests). */
const fact = (label: string, index = 0) =>
  within(screen.getAllByText(label, { selector: 'dt' })[index]?.closest('div') as HTMLElement);
const accept = () => screen.findByRole('button', { name: 'Accept this place' });
const decline = () => screen.findByRole('button', { name: 'Decline this place' });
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

describe('a request that waits for a decision', () => {
  // Break caught: only the place asked for drawn, or the original after it, or both as one run of text, so that an officer decides without seeing what is being replaced.
  it('shows the original place beside the place asked for, who asked, who recorded it and the note', async () => {
    open();
    await page();
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Waiting for a decision' }),
    ).toBeVisible();
    const original = screen.getByRole('heading', { level: 3, name: 'Original place' });
    const asked = screen.getByRole('heading', { level: 3, name: 'Place asked for' });
    expect(original.compareDocumentPosition(asked) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('12 Palm Road, Osu, Accra')).toBeVisible();
    expect(screen.getByText('Opposite the pharmacy')).toBeVisible();
    expect(screen.getByText('4 Cedar Lane, Labone, Accra')).toBeVisible();
    expect(screen.getByText('By the blue gate')).toBeVisible();
    expect(fact('On behalf of').getByText('The recipient')).toBeVisible();
    expect(fact('Recorded').getByText('The rider, 19 Dec, 08:30')).toBeVisible();
    expect(fact('Note').getByText('The recipient is at the shop from now on.')).toBeVisible();
    expect(screen.getByText('Nobody has decided this yet.')).toBeVisible();
    expect(screen.getByText(/A new place was asked for\. It waits for a decision\./)).toBeVisible();
  });

  it('tells a request the sender made, and one the office recorded, in their own words', async () => {
    open([locationChange({ requested_by: 'VENDOR', recorded_by_type: 'OPS', note: null })]);
    await page();
    expect(fact('On behalf of').getByText('The sender')).toBeVisible();
    expect(fact('Recorded').getByText('The office, 19 Dec, 08:30')).toBeVisible();
    expect(fact('Note').getByText('No note was given')).toBeVisible();
  });

  // Break caught: the page working out a verdict of its own (a service area, a corridor day, a price or a route check) from a read that carries none, or drawing the absence of one as an acceptable place.
  it('says plainly what it does not show, and shows no assessment of its own', async () => {
    open();
    await page();
    expect(screen.getByText('This page shows what was recorded about each request.')).toBeVisible();
    expect(
      screen.getByText(
        /does not show the service area, the corridor day, the price or a check of the route.*says what stops it.*The price is on the order’s page/,
      ),
    ).toBeVisible();
    expect(
      screen.queryByText(
        /serviceable|within the area|no change in price|price will not change|can be reached/i,
      ),
    ).toBeNull();
  });

  // Break caught: a route nobody said anything about read as workable, which would draw the new place as one the route can reach.
  it.each([
    [true, 'Said to be reachable on the day’s route'],
    [false, 'Said not to be reachable on the day’s route'],
    [null, 'Not said'],
  ])('tells a route recorded as %s in its own words', async (route, words) => {
    open([
      locationChange({
        attempt_id: LOCATION_ATTEMPT_ID,
        agreement: {
          agreed_by: 'RECIPIENT',
          route_workable: route,
          service_date: '2026-12-19',
          applied: false,
        },
      }),
    ]);
    await page();
    expect(fact('Route to the new place').getByText(words)).toBeVisible();
    if (route === null) expect(screen.queryByText(/reachable on the day/)).toBeNull();
    expect(fact('Agreed by').getByText('The recipient')).toBeVisible();
    expect(fact('Agreed for').getByText('Sat 19 Dec 2026')).toBeVisible();
    expect(
      fact('Agreement applied').getByText(
        'No: the call that was made has not confirmed this place',
      ),
    ).toBeVisible();
  });

  it('tells a receiver the recipient named, and a request no call agreed anything about', async () => {
    open([
      locationChange({
        agreement: { agreed_by: 'DESIGNATED_RECEIVER', service_date: '2026-12-19', applied: false },
      }),
    ]);
    await page();
    expect(fact('Agreed by').getByText('A receiver the recipient named')).toBeVisible();
    expect(fact('Route to the new place').getByText('Not said')).toBeVisible();
  });

  // Break caught (Batch 14's repairs, D2): "Asked by: The recipient" beside "Agreed by: A receiver the recipient named", the request's party read as the person who spoke, so that an officer takes a receiver's word for the recipient's.
  it('tells the party the request is for apart from who spoke on the call, and says it was a receiver who spoke', async () => {
    open([
      locationChange({
        attempt_id: LOCATION_ATTEMPT_ID,
        agreement: { agreed_by: 'DESIGNATED_RECEIVER', service_date: '2026-12-19', applied: false },
      }),
    ]);
    await page();
    expect(fact('On behalf of').getByText('The recipient')).toBeVisible();
    expect(fact('Who spoke on the call').getByText('A receiver the recipient named')).toBeVisible();
    // Nothing says that the recipient asked.
    expect(screen.queryByText('Asked by', { selector: 'dt' })).toBeNull();
    expect(fact('Who spoke on the call').queryByText('The recipient')).toBeNull();
  });

  it('tells the recipient as the one who spoke only where the call recorded it', async () => {
    open([
      locationChange({
        attempt_id: LOCATION_ATTEMPT_ID,
        agreement: {
          agreed_by: 'RECIPIENT',
          route_workable: null,
          service_date: '2026-12-19',
          applied: false,
        },
      }),
    ]);
    await page();
    expect(fact('Who spoke on the call').getByText('The recipient')).toBeVisible();
  });

  // Unknown history stays unknown: a request nobody recorded a speaker for is not told as the recipient's own word.
  it('says that who spoke was not recorded for a request that has no agreement, and does not take it for the recipient', async () => {
    open([locationChange({ recorded_by_type: 'RIDER' })]);
    await page();
    expect(fact('On behalf of').getByText('The recipient')).toBeVisible();
    expect(fact('Who spoke on the call').getByText('Not recorded')).toBeVisible();
    expect(fact('Who spoke on the call').queryByText('The recipient')).toBeNull();
  });

  it('says that no agreement was recorded when none was', async () => {
    open();
    await page();
    expect(screen.getByText('No agreement was recorded for this request.')).toBeVisible();
    expect(screen.queryByText('Route to the new place')).toBeNull();
  });
});

describe('what was decided already', () => {
  // Break caught: an agreement applied by the call told as waiting for an officer, or "no repeat call is needed to confirm this change" left unsaid, so that an officer rings a recipient who has already confirmed.
  it('tells an exact same-day agreement applied by rule: the call confirmed the place and no repeat call is needed to confirm this change', async () => {
    open([appliedByRule()]);
    await page();
    expect(
      screen.getByText(
        /Applied by rule when the call was recorded: the recipient agreed and nothing stood in its way/,
      ),
    ).toBeVisible();
    expect(
      fact('Agreement applied').getByText(
        'The agreed place was applied. No repeat call is needed to confirm this change.',
      ),
    ).toBeVisible();
    expect(document.body.textContent).not.toMatch(/nobody is rung/i);
    expect(fact('Agreed for').getByText('Sat 19 Dec 2026')).toBeVisible();
    expect(
      fact('Route to the new place').getByText('Said to be reachable on the day’s route'),
    ).toBeVisible();
    expect(fact('Decided').getByText('By the system, 19 Dec, 08:31')).toBeVisible();
    // Nothing waits: no heading that says so, and no act to take.
    expect(screen.queryByRole('heading', { name: 'Waiting for a decision' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept this place' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline this place' })).toBeNull();
    expect(screen.getByText(/The latest request was applied by rule\./)).toBeVisible();
  });

  // Break caught (B10-07): a place the call applied told as "nobody is rung again", which is false of a place applied by Ops alone while the rider still owes the call of the delivery day (the database test
  // `place-agreement.db.test.ts` proves the case). The page says that no repeat call is needed to confirm THIS change, that the rider's own call is a separate requirement it does not show, and where the
  // officer sees it; it never tells that call as done or as not needed.
  it('says, beside an agreement the call applied, that the rider’s own call is a separate requirement, that this page does not show it, and where it is shown', async () => {
    open([appliedByRule({ recorded_by_type: 'OPS' })], LOCATION_WORK_KEYS);
    await page();
    const rider = fact('The rider’s own call');
    expect(
      rider.getByText(/A separate requirement: the rider’s own call on the day of delivery/),
    ).toBeVisible();
    expect(rider.getByText(/This page does not show whether it is done/)).toBeVisible();
    // Where the officer sees it: the parcel's call page, which this session may open (it holds the key that reads the calls, as the page itself needs).
    expect(rider.getByRole('link', { name: 'See the call' })).toHaveAttribute(
      'href',
      `/pre-dispatch-confirmation/${LOCATION_ORDER_ID}`,
    );
    expect(document.body.textContent).not.toMatch(/nobody is rung|no one is rung|rung again/i);
    expect(document.body.textContent).not.toMatch(
      /rider’s (own )?call (is|was) (done|made|not needed)/i,
    );
  });

  it('says nothing of the rider’s call for a request with no agreement, and for an agreement the call did not apply', async () => {
    open([
      locationChange({ id: REQUEST_A }),
      appliedByRule({ agreement: exactSameDayAgreement({ applied: false }) }),
    ]);
    await page();
    expect(screen.queryByText('The rider’s own call')).toBeNull();
    expect(screen.queryByRole('link', { name: 'See the call' })).toBeNull();
  });

  it('tells a place applied by a change of the order, and one an officer accepted', async () => {
    open([
      locationChange({
        id: REQUEST_B,
        decision: 'APPLIED_BY_CHANGE',
        decided_at: '2026-12-19T09:00:00.000Z',
        decided_by_type: 'STAFF',
        recorded_at: '2026-12-19T07:00:00.000Z',
      }),
      accepted({ recorded_at: '2026-12-18T07:00:00.000Z' }),
    ]);
    await page();
    expect(
      screen.getByText(
        'Applied by a change of the order, which made exactly this place the one in force.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText('Accepted by an officer: the place was applied to the order.'),
    ).toBeVisible();
    expect(fact('Decided', 0).getByText('By an officer, 19 Dec, 09:00')).toBeVisible();
    expect(fact('Decided', 1).getByText('By an officer, 18 Dec, 14:05')).toBeVisible();
  });

  it('tells a decline with the officer’s note and the moment', async () => {
    open([declined()]);
    await page();
    expect(screen.getByText('Declined by an officer: the order kept its place.')).toBeVisible();
    expect(fact('Why').getByText('The recipient asked for the old place again.')).toBeVisible();
    expect(fact('Decided').getByText('By an officer, 18 Dec, 14:05')).toBeVisible();
  });

  // Break caught: the request that waits lost among older ones, or the history put in an order of the page's own.
  it('puts the request that waits first and the rest after it in the order the API gave them', async () => {
    open([
      accepted({
        id: REQUEST_C,
        recorded_at: '2026-12-19T07:00:00.000Z',
        requested: place('9 Mango Street, Accra'),
      }),
      locationChange({ id: REQUEST_A, recorded_at: '2026-12-18T07:00:00.000Z' }),
      declined({
        id: REQUEST_B,
        recorded_at: '2026-12-17T07:00:00.000Z',
        requested: place('77 Teak Road, Accra'),
      }),
    ]);
    await page();
    const titles = screen
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent)
      .filter((text) => text === 'Waiting for a decision' || text.startsWith('Request of'));
    expect(titles).toEqual([
      'Waiting for a decision',
      'Request of 19 Dec, 07:00',
      'Request of 17 Dec, 07:00',
    ]);
  });
});

describe('the acts on the request that waits', () => {
  // Break caught: an act drawn for a session that does not hold the key of the calls, or a request sent from a screen that offers none. The session that only reads is told what it may not do, in plain words.
  it('offers no act to a session that only reads, tells it so, and sends nothing', async () => {
    const { user } = open([locationChange()], LOCATION_READ_KEYS);
    await page();
    expect(
      await screen.findByText(/Your account can’t work the calls to recipients/),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Accept this place' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline this place' })).toBeNull();
    // Whatever is pressed on the page, no request is written.
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await waitFor(() => {
      expect(sent(LIST)).toHaveLength(2);
    });
    expect(api.requests.filter((request) => request.method !== 'GET')).toEqual([]);
  });

  it('offers no act on a request that was decided, and says nothing of what the session may not do', async () => {
    open([declined()], LOCATION_READ_KEYS);
    await page();
    expect(screen.queryByText(/Your account can’t/)).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Accept this place|Decline this place/ }),
    ).toBeNull();
  });

  // Break caught: acts offered on every request that waits, or on an older one, when the contract has the officer decide the newest.
  it('offers the acts on the newest request that waits only', async () => {
    open([
      locationChange({
        id: REQUEST_B,
        recorded_at: '2026-12-19T09:00:00.000Z',
        requested: place('9 Mango Street, Accra'),
      }),
      locationChange({ id: REQUEST_A, recorded_at: '2026-12-18T09:00:00.000Z' }),
    ]);
    await page();
    expect(await screen.findAllByRole('button', { name: 'Accept this place' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Decline this place' })).toHaveLength(1);
    const waiting = screen.getByRole('heading', { level: 2, name: 'Waiting for a decision' });
    expect(waiting).toBeVisible();
    // The older one is in the history, with no decision recorded, and no act.
    expect(
      screen.getByRole('heading', { level: 2, name: 'Request of 18 Dec, 09:00' }),
    ).toBeVisible();
    expect(screen.getAllByText('Nobody has decided this yet.')).toHaveLength(2);
  });

  // Break caught: the acceptance sent without the version of the list that was read, with no key, with a note nobody asked for, or before it was confirmed.
  it('accepts the place on the version of the list that was read, under a key, and says what was decided', async () => {
    let decided = false;
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [LIST]: () =>
        decided
          ? locationRead([accepted({ id: REQUEST_A })], LOCATION_ETAG_LATER)
          : locationRead([locationChange()]),
      [DECIDE]: () => {
        decided = true;
        return locationDecided(accepted({ id: REQUEST_A }), 'AWAITING_ATTEMPT');
      },
    });
    await page();
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    expect(
      within(dialog).getByText(
        /applied to the order only where it can be: in the same service area and at the same price/,
      ),
    ).toBeVisible();
    expect(
      within(dialog).getByText(
        /If the recipient agreed to exactly this place on the call, that call confirms it and no repeat call is needed to confirm this change/,
      ),
    ).toBeVisible();
    expect(within(dialog).queryByText(/nobody is rung/i)).toBeNull();
    expect(sent(DECIDE)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
    await waitFor(() => {
      expect(sent(DECIDE)).toHaveLength(1);
    });
    expect(sent(DECIDE)[0]?.headers.get('If-Match')).toBe(LOCATION_ETAG);
    expect(sent(DECIDE)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(KEY);
    expect(await bodyOf(DECIDE)).toEqual({ request_id: REQUEST_A, decision: 'ACCEPT' });
    expect(
      await screen.findByText(
        'Accepted. The place that was asked for is now the place of this order.',
      ),
    ).toBeVisible();
    expect(screen.getByText('Where the call stands now: Waiting for the call.')).toBeVisible();
    // What was decided takes the focus: the button that opened the question is gone, and a keyboard user is not left at the top of the page.
    expect(document.activeElement).toHaveTextContent(/Accepted\. The place that was asked for/);
    // The list is read again, as the contract says (the decision's answer is not the list), and shows the request as decided.
    await waitFor(() => {
      expect(sent(LIST)).toHaveLength(2);
    });
    expect(
      await screen.findByText('Accepted by an officer: the place was applied to the order.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Accept this place' })).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // Break caught: the acts drawn again on a request the officer has just decided because the list that says so could not be read: a second press would decide it twice.
  it('does not offer the acts again on a request it has just decided, though the list could not be read again', async () => {
    let decided = false;
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [LIST]: () =>
        decided ? refusal(503, 'SERVICE_UNAVAILABLE') : locationRead([locationChange()]),
      [DECIDE]: () => {
        decided = true;
        return locationDecided(accepted({ id: REQUEST_A }));
      },
    });
    await page();
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
    expect(
      await screen.findByText(
        'Accepted. The place that was asked for is now the place of this order.',
      ),
    ).toBeVisible();
    // The page keeps what it read, says that it could not be refreshed, and offers no act on the request that was decided.
    expect(await screen.findByText('This could not be refreshed.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Accept this place' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline this place' })).toBeNull();
    expect(sent(DECIDE)).toHaveLength(1);
  });

  it('cancels an acceptance without sending anything', async () => {
    const { user } = open();
    await page();
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(sent(DECIDE)).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Accept this place' })).toBeVisible();
  });

  // Break caught: a decline sent with no note, with blanks as the note, or with a note the contract would refuse (too long, or more than one line), and the note sent as it was typed with its blanks.
  it('declines with a note that is trimmed, and sends no decline without one', async () => {
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [DECIDE]: () => locationDecided(declined({ id: REQUEST_A })),
    });
    await page();
    await user.click(await decline());
    const dialog = await screen.findByRole('alertdialog', { name: 'Decline this place?' });
    expect(
      within(dialog).getByText(
        /The order keeps the place it had, and the parcel goes back to be called/,
      ),
    ).toBeVisible();
    const confirm = () => within(dialog).getByRole('button', { name: 'Decline this place' });
    await user.click(confirm());
    expect(await within(dialog).findByText('Write why the place is declined.')).toBeVisible();
    expect(sent(DECIDE)).toHaveLength(0);
    const note = within(dialog).getByRole('textbox', { name: /Why it is declined/ });
    await user.type(note, '   ');
    await user.click(confirm());
    expect(await within(dialog).findByText('Write why the place is declined.')).toBeVisible();
    expect(sent(DECIDE)).toHaveLength(0);
    await user.clear(note);
    await user.click(note);
    await user.paste('x'.repeat(501));
    await user.click(confirm());
    expect(
      await within(dialog).findByText('The note is too long. Use at most 500 characters.'),
    ).toBeVisible();
    expect(sent(DECIDE)).toHaveLength(0);
    await user.clear(note);
    await user.type(note, 'One line{Enter}and another');
    await user.click(confirm());
    expect(await within(dialog).findByText('Keep the note to one line.')).toBeVisible();
    expect(sent(DECIDE)).toHaveLength(0);
    await user.clear(note);
    await user.type(note, '  The recipient asked for the old place again.  ');
    await user.click(confirm());
    await waitFor(() => {
      expect(sent(DECIDE)).toHaveLength(1);
    });
    expect(await bodyOf(DECIDE)).toEqual({
      request_id: REQUEST_A,
      decision: 'DECLINE',
      note: 'The recipient asked for the old place again.',
    });
    expect(sent(DECIDE)[0]?.headers.get('If-Match')).toBe(LOCATION_ETAG);
    expect(
      await screen.findByText(
        'Declined. The order keeps the place it had, and the parcel goes back to be called.',
      ),
    ).toBeVisible();
  });

  // Break caught: a note the server refused left unmarked, so that the officer is told something was wrong with no field to look at.
  it('marks the note when the server refuses it as written', async () => {
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [DECIDE]: () =>
        refusal(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/note', rule: 'phone_number' }],
        }),
    });
    await page();
    await user.click(await decline());
    const dialog = await screen.findByRole('alertdialog', { name: 'Decline this place?' });
    const note = within(dialog).getByRole('textbox', { name: /Why it is declined/ });
    await user.type(note, 'Ring the recipient');
    await user.click(within(dialog).getByRole('button', { name: 'Decline this place' }));
    expect(await within(dialog).findAllByText(/it was not accepted as written/)).not.toHaveLength(
      0,
    );
    await waitFor(() => {
      expect(note).toHaveAttribute('aria-invalid', 'true');
    });
    expect(note).toHaveValue('Ring the recipient');
  });

  // Break caught: a lost answer sent again as a new act (a new key or a changed body), or one that cannot be sent again, so that the act is done twice or left in doubt.
  it('sends the same decision again, under the same key, after an answer was lost, and does not repeat the act', async () => {
    let attempts = 0;
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [DECIDE]: () => {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : locationDecided(declined({ id: REQUEST_A }));
      },
    });
    await page();
    await user.click(await decline());
    const dialog = await screen.findByRole('alertdialog', { name: 'Decline this place?' });
    await user.type(
      within(dialog).getByRole('textbox', { name: /Why it is declined/ }),
      'The old place stands',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Decline this place' }));
    expect(
      await within(dialog).findByText(/We could not confirm whether this was done/),
    ).toBeVisible();
    // The note cannot be changed while the outcome is in doubt: a changed note would be another act.
    expect(within(dialog).getByRole('textbox', { name: /Why it is declined/ })).toHaveAttribute(
      'readonly',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(sent(DECIDE)).toHaveLength(2);
    });
    const [first, second] = sent(DECIDE);
    expect(first?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(second?.headers.get('Idempotency-Key')).toBe(first?.headers.get('Idempotency-Key'));
    expect(second?.headers.get('If-Match')).toBe(first?.headers.get('If-Match'));
    expect(await second?.clone().text()).toBe(await first?.clone().text());
    expect(
      await screen.findByText(
        'Declined. The order keeps the place it had, and the parcel goes back to be called.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('an answer that was lost', () => {
  // Break caught: the record that settles a doubt not read, so that an officer who cannot tell whether their decision was made is left looking at a question about a request that is already decided, or sends it again.
  it('is settled by reading the requests: the question closes and the request is shown as it was decided', async () => {
    let lost = false;
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [LIST]: () =>
        lost
          ? locationRead([accepted({ id: REQUEST_A })], LOCATION_ETAG_LATER)
          : locationRead([locationChange()]),
      [DECIDE]: () => {
        // The act was done, and its answer never arrived.
        lost = true;
        return Promise.reject(new TypeError('Failed to fetch'));
      },
    });
    await page();
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
    expect(
      await within(dialog).findByText(/We could not confirm whether this was done/),
    ).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Check the record' }));
    expect(
      await screen.findByText('Accepted by an officer: the place was applied to the order.'),
    ).toBeVisible();
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    // Nothing was sent again, and no act is offered on what is decided.
    expect(sent(DECIDE)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Accept this place' })).toBeNull();
  });
});

describe('a place that cannot be applied', () => {
  const ORDER = `/orders/${LOCATION_ORDER_ID}`;
  const RULES = [
    [
      'needs_terms_change',
      /terms would have to change.*another approves it.*both prices are kept.*Nothing was changed/,
      [
        ['Open the order to ask for the change', ORDER],
        ['See the changes of terms', '/order-terms-changes'],
      ],
    ],
    ['order_progressed', /Settle the payment first.*Nothing was changed/, []],
    [
      'order_dispatched',
      /parcel has been dispatched.*Handle it at the next stop.*Nothing was changed/,
      [],
    ],
    [
      'held',
      /parcel is held.*Resolve the hold first.*Nothing was changed/,
      [['See the held parcels', '/held-parcels']],
    ],
    [
      'correction_open',
      /Decide that change first.*Nothing was changed/,
      [['See the changes waiting for a decision', '/order-terms-changes']],
    ],
    [
      'order_not_confirmed',
      /changed by amending the order.*Nothing was changed/,
      [['Open the order to amend it', ORDER]],
    ],
    ['lane_not_supported', /nothing to do from this page.*Nothing was changed/, []],
  ] as const;

  // Break caught: a refusal that has a reason told as a failure to save, a next act left unsaid, or a link to a page that is not the next act.
  it.each(RULES)('tells %s with the next act and its pages', async (rule, words, links) => {
    const { user } = open([locationChange()], LOCATION_ORDER_KEYS, {
      [ORDER_READ]: () => orderRead(LOCATION_ORDER_ID),
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT', { rule, next_action: 'THE_APIS_OWN_WORDS' }),
    });
    await page();
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
    expect(await within(dialog).findByText(words)).toBeVisible();
    for (const [name, href] of links) {
      expect(within(dialog).getByRole('link', { name })).toHaveAttribute('href', href);
    }
    expect(within(dialog).queryAllByRole('link')).toHaveLength(links.length);
    expect(within(dialog).queryByText(/THE_APIS_OWN_WORDS|Diagnostic text/)).toBeNull();
    expect(sent(DECIDE)).toHaveLength(1);
  });

  // Break caught: a link to a page the session cannot open, which would be drawn and then refused.
  it('offers no link to a page the session may not open, and keeps the one it may', async () => {
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'needs_terms_change' }),
    });
    await page();
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
    expect(await within(dialog).findByText(/terms would have to change/)).toBeVisible();
    expect(within(dialog).queryAllByRole('link')).toHaveLength(0);
  });

  it('tells the held parcels to a session that reads, whatever else it may open', async () => {
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'held' }),
    });
    await page();
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
    expect(
      await within(dialog).findByRole('link', { name: 'See the held parcels' }),
    ).toHaveAttribute('href', '/held-parcels');
  });

  // Break caught: a rule nobody wrote words for hidden, so that a refusal with a reason says nothing of it.
  it('tells a rule it has no words for in sentence case and never hides it', async () => {
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'something_new_here' }),
    });
    await page();
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
    expect(
      await within(dialog).findByText('The rule that stopped it: Something new here.'),
    ).toBeVisible();
    expect(within(dialog).getByText(/The requests changed after you opened them/)).toBeVisible();
    // Its words say that the requests are read again, so they are.
    await waitFor(() => {
      expect(sent(LIST)).toHaveLength(2);
    });
  });

  it('never draws the diagnostic of the server, and tells a refusal of authority in plain words', async () => {
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [DECIDE]: () => refusal(403, 'INSUFFICIENT_AUTHORITY'),
    });
    await page();
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
    expect(
      await within(dialog).findByText('This needs a higher authority than your session has.'),
    ).toBeVisible();
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
  });
});

describe('a decision that went stale', () => {
  // Break caught: a stale decision that leaves the page as it was (so that the next try is refused again with the old version), or one that loses what the officer wrote.
  it('reads the requests again after it, keeps the note, and decides on the new version as a new act', async () => {
    let reads = 0;
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [LIST]: () => {
        reads += 1;
        return reads === 1
          ? locationRead([locationChange()])
          : locationRead([locationChange(), declined({ id: REQUEST_C })], LOCATION_ETAG_LATER);
      },
      [DECIDE]: () =>
        sent(DECIDE).length === 1
          ? refusal(409, 'STATE_CONFLICT', { rule: 'etag_mismatch' })
          : locationDecided(declined({ id: REQUEST_A })),
    });
    await page();
    await user.click(await decline());
    const dialog = await screen.findByRole('alertdialog', { name: 'Decline this place?' });
    await user.type(
      within(dialog).getByRole('textbox', { name: /Why it is declined/ }),
      'The old place stands',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Decline this place' }));
    expect(
      await within(dialog).findByText(/The requests changed while you were deciding.*read again/),
    ).toBeVisible();
    // The list was read again without the officer pressing anything, and the note is where it was.
    await waitFor(() => {
      expect(sent(LIST)).toHaveLength(2);
    });
    expect(within(dialog).getByRole('textbox', { name: /Why it is declined/ })).toHaveValue(
      'The old place stands',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Reload the record' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Decline this place' }));
    await waitFor(() => {
      expect(sent(DECIDE)).toHaveLength(2);
    });
    const [first, second] = sent(DECIDE);
    expect(first?.headers.get('If-Match')).toBe(LOCATION_ETAG);
    expect(second?.headers.get('If-Match')).toBe(LOCATION_ETAG_LATER);
    // Another act, with its own key, about the version the officer has now read.
    expect(second?.headers.get('Idempotency-Key')).not.toBe(first?.headers.get('Idempotency-Key'));
    expect(await bodyOf(DECIDE)).toEqual({
      request_id: REQUEST_A,
      decision: 'DECLINE',
      note: 'The old place stands',
    });
  });

  // Break caught: a decision somebody else made first told as a failure to save, or left unread, so that the officer decides again about what is already decided.
  it('tells a request that was decided already, and reads the requests again', async () => {
    let reads = 0;
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [LIST]: () => {
        reads += 1;
        return reads === 1
          ? locationRead([locationChange()])
          : locationRead([declined({ id: REQUEST_A })], LOCATION_ETAG_LATER);
      },
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'already_decided' }),
    });
    await page();
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
    await waitFor(() => {
      expect(sent(LIST)).toHaveLength(2);
    });
    expect(
      await screen.findByText('Declined by an officer: the order kept its place.'),
    ).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // Break caught: a question left open about a request somebody else already decided, which would be answered with a refusal for every try.
  it('closes the question when the request was decided in the meantime, and says so', async () => {
    let reads = 0;
    const { user } = open([locationChange()], LOCATION_WORK_KEYS, {
      [LIST]: () => {
        reads += 1;
        return reads === 1
          ? locationRead([locationChange()])
          : locationRead([accepted({ id: REQUEST_A })], LOCATION_ETAG_LATER);
      },
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'etag_mismatch' }),
    });
    await page();
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
    expect(
      await screen.findByText(
        'The requests changed while you were deciding. They are shown as they are now: look at them before you decide.',
      ),
    ).toBeVisible();
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(
      screen.getByText('Accepted by an officer: the place was applied to the order.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Accept this place' })).toBeNull();
  });
});

describe('what a decision moves', () => {
  // Break caught: a decision that leaves the call's record, the queue of the calls, the held parcels, the ready pool, the day's runs, a run, the order or the counts beside the menu as they were.
  it('tells every read that shows the parcel that it moved, and reads the counts again', async () => {
    let decided = false;
    const { user, queryClient } = open([locationChange()], LOCATION_WORK_KEYS, {
      [LIST]: () =>
        locationRead(
          decided ? [accepted({ id: REQUEST_A })] : [locationChange()],
          decided ? LOCATION_ETAG_LATER : LOCATION_ETAG,
        ),
      [DECIDE]: () => {
        decided = true;
        return locationDecided(accepted({ id: REQUEST_A }));
      },
    });
    const families = [
      confirmationRecordKey(LOCATION_ORDER_ID),
      confirmationQueueKey,
      heldParcelsKey,
      poolKey,
      runListKey,
      runKey('6f708192-a3b4-4f20-8b4c-5d6e7f8091a2'),
      orderKey(LOCATION_ORDER_ID),
    ];
    for (const key of families) queryClient.setQueryData(key, { seeded: true });
    await page();
    const summaryBefore = requestsTo(api, '/ops/queue-summary').length;
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
    await screen.findByText(/Accepted\. The place that was asked for/);
    for (const key of families) {
      expect(queryClient.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
    }
    // The list itself is read again, and the counts beside the menu.
    await waitFor(() => {
      expect(sent(LIST)).toHaveLength(2);
    });
    await waitFor(() => {
      expect(requestsTo(api, '/ops/queue-summary').length).toBeGreaterThan(summaryBefore);
    });
  });

  // Break caught: a refused decision that tells the other screens that something moved, and reads everything again for nothing.
  it('tells nothing when the decision was refused', async () => {
    const { user, queryClient } = open([locationChange()], LOCATION_WORK_KEYS, {
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'held' }),
    });
    queryClient.setQueryData(confirmationRecordKey(LOCATION_ORDER_ID), { seeded: true });
    await page();
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
    await within(dialog).findByText(/parcel is held/);
    expect(queryClient.getQueryState(confirmationRecordKey(LOCATION_ORDER_ID))?.isInvalidated).toBe(
      false,
    );
    expect(sent(LIST)).toHaveLength(1);
  });
});

describe('the words people typed', () => {
  // Break caught: a telephone number typed into an address, a landmark or a note drawn as it was typed, with a slash, a dash or repeated spaces in it.
  it('are masked of a number, however it is grouped', async () => {
    open([
      locationChange({
        original: place('12 Palm Road, ring 024/012  3567 at the gate', 'Gate 0244 000 111'),
        requested: place('4 Cedar Lane, +233 24 012 3567', 'Call 024-012-3567'),
        note: 'Ring 0244/000   111 first',
      }),
      declined({
        id: REQUEST_B,
        recorded_at: '2026-12-17T08:00:00.000Z',
        original: place('1 Mango Street'),
        requested: place('2 Teak Street'),
        decision_note: 'Ask on 024 012 3567 instead',
      }),
    ]);
    await page();
    const everything = document.body.textContent;
    for (const digits of [
      '0240123567',
      '024/012',
      '012  3567',
      '0244 000 111',
      '024-012-3567',
      '024 012 3567',
      '0244/000',
    ]) {
      expect(everything, digits).not.toContain(digits);
    }
    expect(everything).toMatch(/\*+567/);
    expect(everything).toMatch(/\*+111/);
  });
});

describe('which order it is', () => {
  const sentence = () => document.querySelector('.ui-record-header__sentence')?.textContent ?? '';
  const withOrder = (id = LOCATION_ORDER_ID, code = ORDER_CODE_OF_THE_TESTS) => ({
    [`GET /orders/${id}`]: () => orderRead(id, code),
  });

  // Break caught (B10-08): a page of a changed place that names no order, so that an officer who decides between two orders that look alike has only the places to tell them apart.
  it('names the order by the code its own read gives, in the header and in the title of the tab', async () => {
    open([locationChange()], LOCATION_ORDER_KEYS, withOrder());
    await page();
    await waitFor(() => {
      expect(sentence()).toBe(
        `Order ${ORDER_CODE_OF_THE_TESTS}. A new place was asked for. It waits for a decision.`,
      );
    });
    await waitFor(() => {
      expect(document.title).toBe(
        `Requests to change the place · ${ORDER_CODE_OF_THE_TESTS} · Melarc Ops Portal`,
      );
    });
  });

  // Break caught (B10-08): the order's read, which carries the recipient's number in full (it is the order's own page's read), drawn on a page that needs only the order's code.
  it('draws nothing of the order but its code: no number of the recipient from the read that names it', async () => {
    open([locationChange()], LOCATION_ORDER_KEYS, withOrder());
    await page();
    await screen.findByText(new RegExp(`^Order ${ORDER_CODE_OF_THE_TESTS}\\.`));
    expect(document.body.textContent).not.toMatch(/233\s?24|024\s?123|\+233|0241234567/);
    expect(document.body.innerHTML).not.toMatch(/233241234567|024 123 4567/);
  });

  // Break caught (B10-08): a question that does not say which order it decides, however clear the page behind it: the decision of a place is made in the question.
  it('names the order in the question of each decision', async () => {
    const { user } = open([locationChange()], LOCATION_ORDER_KEYS, withOrder());
    await page();
    await screen.findByText(new RegExp(`^Order ${ORDER_CODE_OF_THE_TESTS}\\.`));
    await user.click(await accept());
    const acceptDialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    expect(
      within(acceptDialog).getByText(`This is about order ${ORDER_CODE_OF_THE_TESTS}.`),
    ).toBeVisible();
    await user.click(within(acceptDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    await user.click(await decline());
    const declineDialog = await screen.findByRole('alertdialog', { name: 'Decline this place?' });
    expect(
      within(declineDialog).getByText(`This is about order ${ORDER_CODE_OF_THE_TESTS}.`),
    ).toBeVisible();
  });

  // Break caught (B10-08): the page of one order naming the other, between two orders whose codes differ in one character and whose recipient has one name: direct entry must name exactly the order in the address.
  it('names exactly the order whose identifier is in the address, between two orders that differ in one character and have the same recipient', async () => {
    const similarPath = `/orders/${SIMILAR_ORDER}/delivery-location-change`;
    api = installFakeApi(
      locationApi(LOCATION_ORDER_KEYS, {
        [LIST]: () => locationRead([locationChange()]),
        [`GET ${similarPath}`]: () => locationRead([locationChange()]),
        ...withOrder(LOCATION_ORDER_ID, ORDER_CODE_OF_THE_TESTS),
        ...withOrder(SIMILAR_ORDER, SIMILAR_ORDER_CODE),
      }),
    );
    const first = renderApp(PATH);
    await screen.findByText(new RegExp(`^Order ${ORDER_CODE_OF_THE_TESTS}\\.`));
    expect(document.body.textContent).not.toContain(SIMILAR_ORDER_CODE);
    first.unmount();

    const second = renderApp(similarPath);
    await screen.findByText(new RegExp(`^Order ${SIMILAR_ORDER_CODE}\\.`));
    expect(document.body.textContent).not.toContain(ORDER_CODE_OF_THE_TESTS);
    await second.user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    expect(within(dialog).getByText(`This is about order ${SIMILAR_ORDER_CODE}.`)).toBeVisible();
    expect(within(dialog).queryByText(new RegExp(ORDER_CODE_OF_THE_TESTS))).toBeNull();
  });

  // Break caught (B10-08): the code of another order drawn under this page because the read of this one was answered with that one.
  it('never names an order by an answer that is for another order', async () => {
    open([locationChange()], LOCATION_ORDER_KEYS, {
      [ORDER_READ]: () => orderRead(SIMILAR_ORDER, SIMILAR_ORDER_CODE),
    });
    await page();
    expect(await screen.findByText(/The order’s code could not be read just now\./)).toBeVisible();
    expect(document.body.textContent).not.toContain(SIMILAR_ORDER_CODE);
  });

  // Break caught (B10-08): a broader permission forced to name the order (the read of the price asked for a session that holds none), or a question that says nothing where it names nobody.
  it('says plainly that the order’s code is not shown to a session that may not read the price, in the page and in the question, and asks for no order', async () => {
    const { user } = open([locationChange()], LOCATION_WORK_KEYS);
    await page();
    await waitFor(() => {
      expect(sentence()).toBe(
        'The order’s code is not shown to your account. A new place was asked for. It waits for a decision.',
      );
    });
    await user.click(await accept());
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    expect(
      within(dialog).getByText('The order’s code is not shown to your account.'),
    ).toBeVisible();
    expect(
      api.requests.some(
        (request) => new URL(request.url).pathname === `/api/v1/orders/${LOCATION_ORDER_ID}`,
      ),
    ).toBe(false);
  });

  it('says that the code could not be read when the order’s read fails, and keeps the page and its acts', async () => {
    open([locationChange()], LOCATION_ORDER_KEYS, {
      [ORDER_READ]: () => refusal(500, 'INTERNAL_ERROR'),
    });
    await page();
    await waitFor(() => {
      expect(sentence()).toBe(
        'The order’s code could not be read just now. A new place was asked for. It waits for a decision.',
      );
    });
    expect(await accept()).toBeVisible();
    expect(await decline()).toBeVisible();
  });

  // Break caught (B10-08): a code taken from the address (a label in the query or the hash).
  it('takes nothing of the order’s name from the address', async () => {
    open(
      [locationChange()],
      LOCATION_ORDER_KEYS,
      withOrder(),
      `${PATH}?order=ACC-OR-LABEL1&code=ACC-OR-LABEL2#ACC-OR-LABEL3`,
    );
    await page();
    await screen.findByText(new RegExp(`^Order ${ORDER_CODE_OF_THE_TESTS}\\.`));
    expect(document.body.textContent).not.toMatch(/LABEL/);
    expect(document.title).not.toMatch(/LABEL/);
  });
});

describe('the way in and the way back', () => {
  it('goes back to the call, and offers no way to the order to a session that may not open it', async () => {
    open([locationChange()], LOCATION_WORK_KEYS);
    await page();
    expect(screen.getByRole('link', { name: 'Back to the call' })).toHaveAttribute(
      'href',
      `/pre-dispatch-confirmation/${LOCATION_ORDER_ID}`,
    );
    expect(screen.queryByRole('link', { name: 'Open the order' })).toBeNull();
  });

  it('opens the order for a session that may', async () => {
    open([locationChange()], LOCATION_ORDER_KEYS, {
      [ORDER_READ]: () => orderRead(LOCATION_ORDER_ID),
    });
    await page();
    expect(screen.getByRole('link', { name: 'Open the order' })).toHaveAttribute(
      'href',
      `/orders/${LOCATION_ORDER_ID}`,
    );
  });

  // Break caught: a read sent for an address that is not an order, or a page that draws nothing for it.
  it('is not found for an address that is not an order, and reads nothing', async () => {
    open([locationChange()], LOCATION_WORK_KEYS, {}, '/orders/not-an-id/delivery-location-change');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
    expect(sent(LIST)).toHaveLength(0);
  });

  // Break caught: an order that is not there, or one of another hub, told as a failure to load (with a retry that cannot work) or in the server's words.
  it.each([
    [404, 'NOT_FOUND', 'This order could not be found.'],
    [403, 'HUB_SCOPE_VIOLATION', 'This record belongs to a hub your account does not work in.'],
  ])('tells a read refused as %s %s in plain words, with no retry', async (status, code, words) => {
    open([], LOCATION_WORK_KEYS, { [LIST]: () => refusal(status, code) });
    await alertSaying(words);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
  });

  // Break caught: the page drawn, or its read sent, for a session that cannot read the calls: the route stops it.
  it('is stopped at the route for a session that cannot read the calls, and reads nothing', async () => {
    open([locationChange()], []);
    expect(await screen.findByText(/Your account can’t see the calls to recipients/)).toBeVisible();
    expect(sent(LIST)).toHaveLength(0);
  });

  it('goes back to the call when it is empty, and says nobody asked for another place', async () => {
    open([]);
    await page();
    expect(
      await screen.findByRole('heading', { name: 'No request to change the place' }),
    ).toBeVisible();
    expect(
      screen.getAllByText(/Nobody has asked for this parcel to go to another place\./),
    ).not.toHaveLength(0);
    expect(screen.getByRole('link', { name: 'Back to the call' })).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /Accept this place|Decline this place/ }),
    ).toBeNull();
  });
});

describe('a narrow screen and the keyboard', () => {
  // Break caught: a table of requests that scrolls sideways at 320 px: the page is lists of facts, and the places wrap.
  it('is made of lists of facts and no table, and its places wrap instead of scrolling sideways', () => {
    const css = readFileSync(resolve(import.meta.dirname, 'location-change.css'), 'utf8');
    expect(css).toMatch(/grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,/);
    expect(css).toMatch(/overflow-wrap:\s*anywhere/);
    expect(css).not.toMatch(/overflow-x:\s*(scroll|auto)/);
    expect(css).not.toMatch(/white-space:\s*nowrap/);
  });

  it('draws no table, and one list of facts for each place and each part of a request', async () => {
    open([locationChange(), appliedByRule()]);
    await page();
    await screen.findByRole('heading', { level: 2, name: 'Waiting for a decision' });
    expect(screen.queryByRole('table')).toBeNull();
    expect(document.querySelectorAll('dl').length).toBeGreaterThanOrEqual(6);
  });

  // Break caught: an act that cannot be reached or opened from the keyboard, or a dialog that does not give focus back to what opened it.
  it('is used from the keyboard: Tab reaches the act, Enter opens its dialog, and focus goes back', async () => {
    const { user } = open();
    await page();
    const button = await accept();
    for (let step = 0; step < 40 && document.activeElement !== button; step += 1) await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(button).toHaveFocus();
    expect(sent(DECIDE)).toHaveLength(0);
  });
});

describeInterfaceStates('the requests to change the place', {
  loading: {
    test: async () => {
      open([], LOCATION_WORK_KEYS, { [LIST]: () => new Promise<Response>(() => undefined) });
      expect(await screen.findByText('Loading the requests…')).toBeVisible();
    },
  },
  empty: {
    test: async () => {
      open([]);
      expect(
        await screen.findByRole('heading', { name: 'No request to change the place' }),
      ).toBeVisible();
    },
  },
  'validation error': {
    test: async () => {
      const { user } = open();
      await user.click(await decline());
      const dialog = await screen.findByRole('alertdialog', { name: 'Decline this place?' });
      await user.click(within(dialog).getByRole('button', { name: 'Decline this place' }));
      expect(await within(dialog).findByText('Write why the place is declined.')).toBeVisible();
      expect(sent(DECIDE)).toHaveLength(0);
    },
  },
  error: {
    test: async () => {
      open([], LOCATION_WORK_KEYS, { [LIST]: () => refusal(500, 'INTERNAL_ERROR') });
      await alertSaying('The requests to change the place could not be loaded.');
      expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
    },
  },
  retry: {
    test: async () => {
      let attempts = 0;
      const { user } = open([], LOCATION_WORK_KEYS, {
        [LIST]: () => {
          attempts += 1;
          return attempts === 1
            ? refusal(503, 'SERVICE_UNAVAILABLE')
            : locationRead([locationChange()]);
        },
      });
      await alertSaying(/could not be loaded/);
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('heading', { name: 'Waiting for a decision' })).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      let reads = 0;
      const { user } = open([], LOCATION_WORK_KEYS, {
        [LIST]: () => {
          reads += 1;
          return reads === 1
            ? locationRead([locationChange()])
            : locationRead([locationChange()], LOCATION_ETAG_LATER);
        },
        [DECIDE]: () => refusal(409, 'STATE_CONFLICT', { rule: 'etag_mismatch' }),
      });
      await user.click(await accept());
      const dialog = await screen.findByRole('alertdialog', { name: 'Accept this place?' });
      await user.click(within(dialog).getByRole('button', { name: 'Accept this place' }));
      expect(
        await within(dialog).findByText(/The requests changed while you were deciding/),
      ).toBeVisible();
      await waitFor(() => {
        expect(sent(LIST)).toHaveLength(2);
      });
    },
  },
  success: {
    test: async () => {
      open();
      expect(await screen.findByRole('heading', { name: 'Waiting for a decision' })).toBeVisible();
      expect(screen.getByText('4 Cedar Lane, Labone, Accra')).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open([], LOCATION_WORK_KEYS, { [LIST]: () => refusal(403, 'PERMISSION_DENIED') });
      await alertSaying('Your account can’t see the calls to recipients.');
    },
  },
});
