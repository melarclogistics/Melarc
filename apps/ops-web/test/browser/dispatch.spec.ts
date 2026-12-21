import type { Page } from '@playwright/test';

import { ORDER_A, VERSION_A } from '../../src/test-support/confirmation-data';
import {
  COMMITMENT_ORDER,
  MONDAY_ONLY,
  ONE_PROMISE,
  promise,
} from '../../src/test-support/commitment-data';
import {
  LOCATION_ORDER_ID,
  REQUEST_A,
  appliedByRule,
  locationChange,
} from '../../src/test-support/location-data';
import { APPROVAL_ID, ORDER, RUN_ID, STOP } from '../../src/test-support/run-data';
import { stubDispatchActs, type ActsOptions } from './support/dispatch-acts-api';
import {
  HUBS,
  KEYS,
  stubDispatchApi,
  type DispatchApi,
  type DispatchWorld,
} from './support/dispatch-api';
import { expect, test } from './support/guarded-test';
import { watchPage, wcagViolations } from './support/page';
import { overflowOf } from './support/shell';
import { expectNoTableScrollsSideways } from './support/tables';

/**
 * The dispatch screens of SLICE-002 (E2 to E4) in a real browser: the queue of the calls to recipients and one parcel's call, the held parcels, the ready pool, the day's runs and a run's page.
 * What jsdom cannot show is here: the layout at the verified widths with axe (WCAG 2.2 A and AA), no sideways scrolling at 320 px, and that no screen draws a recipient's number in full where it must
 * not, nor a control that starts a run. **The API is a small stand-in for the reads** (`support/dispatch-api.ts`) and answers no write: these screens' acts are proved by their component tests, and
 * the scenarios that need a stateful stand-in (a call recorded, a run approved, the receipt and the recall) are owed to a later spec.
 *
 * The same file runs against the production build and against the development server (strict mode runs every effect twice).
 */
const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 320, height: 640 },
] as const;

/** A number of the sample answers that a staff read carries in full: the queue and the run's parcels carry one each, and the pool's cards another. */
const A_NUMBER_IN_FULL = /\+?233\d{9}/;

interface Screen {
  readonly name: string;
  readonly path: string;
  readonly world: DispatchWorld;
  readonly heading: string;
  /** What shows that the page drew what it was given, so that a scan reads a screen and not its loading state. */
  readonly ready: (page: Page) => Promise<void>;
  /** Whether the page is the authorised record of a call, the one place a number to dial is drawn. */
  readonly dialsANumber?: true;
  /** The order the page names by its own read (`getOrder`, for a session that holds the price key; B10-08), under the code given: the stand-in of the acts answers it, and the reads' stand-in answers nothing of an order. */
  readonly orders?: readonly { readonly id: string; readonly code: string }[];
}

const calls: DispatchWorld = { hub: HUBS.calls, permissions: KEYS.calls };
const planner: DispatchWorld = { hub: HUBS.pool, permissions: KEYS.planner };
const dispatcher: DispatchWorld = { hub: HUBS.run, permissions: KEYS.dispatcher };

const SCREENS: readonly Screen[] = [
  {
    name: 'the queue of the calls',
    path: '/pre-dispatch-confirmation',
    world: calls,
    heading: 'Recipient confirmation',
    ready: async (page) => {
      await expect(page.getByText('ACC-OR-9XM4TQ').filter({ visible: true }).first()).toBeVisible();
    },
  },
  {
    name: 'one parcel’s call',
    path: `/pre-dispatch-confirmation/${ORDER_A}`,
    world: calls,
    heading: 'ACC-OR-7KQ2MZ',
    ready: async (page) => {
      await expect(page.getByText('No answer').first()).toBeVisible();
    },
    dialsANumber: true,
  },
  {
    name: 'the held parcels',
    path: '/held-parcels',
    world: calls,
    heading: 'Held parcels',
    ready: async (page) => {
      await expect(page.getByText('ACC-OR-7KQ2MZ').first()).toBeVisible();
    },
  },
  {
    name: 'the ready pool',
    path: '/ready-pool',
    world: planner,
    heading: 'Ready pool',
    ready: async (page) => {
      await expect(page.getByText('Kojo Antwi').filter({ visible: true }).first()).toBeVisible();
    },
  },
  {
    name: 'the day’s runs',
    path: '/delivery-runs',
    world: planner,
    heading: 'Delivery runs',
    ready: async (page) => {
      await expect(page.getByText('ACC-DR-AAA333').first()).toBeVisible();
    },
  },
  {
    name: 'the requests to change the place',
    path: `/orders/${LOCATION_ORDER_ID}/delivery-location-change`,
    world: { hub: HUBS.calls, permissions: KEYS.orderDay },
    orders: [{ id: LOCATION_ORDER_ID, code: 'ACC-OR-7KQ2MZ' }],
    heading: 'Requests to change the place',
    ready: async (page) => {
      await expect(page.getByText('4 Cedar Lane, Labone, Accra').first()).toBeVisible();
    },
  },
  {
    name: 'the days promised',
    path: `/orders/${COMMITMENT_ORDER}/delivery-commitment`,
    world: { hub: HUBS.calls, permissions: KEYS.orderDay },
    orders: [{ id: COMMITMENT_ORDER, code: 'ACC-OR-7KQ2MZ' }],
    heading: 'The days promised',
    ready: async (page) => {
      await expect(page.getByText('2nd promise', { exact: false }).first()).toBeVisible();
    },
  },
  {
    name: 'a run’s page',
    path: `/delivery-runs/${RUN_ID}`,
    world: dispatcher,
    heading: 'ACC-DR-7KQ2MZ',
    ready: async (page) => {
      await expect(page.getByText('Kofi Rider').first()).toBeVisible();
    },
  },
];

const screenNamed = (name: string): Screen => {
  const found = SCREENS.find((one) => one.name === name);
  if (found === undefined) throw new Error(`There is no screen named ${name} in this file.`);
  return found;
};

async function reach(
  page: Page,
  screen: Screen,
): Promise<{ api: DispatchApi; watch: ReturnType<typeof watchPage> }> {
  const watch = watchPage(page);
  const api = await stubDispatchApi(page, screen.world);
  // The order that names a page is read by the page's own read: answered by the stand-in of the acts, which hands every other request on to the reads'.
  if (screen.orders !== undefined) await stubDispatchActs(page, api, { orders: screen.orders });
  await page.goto(screen.path);
  await expect(page.getByRole('heading', { level: 1, name: screen.heading })).toBeVisible();
  await screen.ready(page);
  return { api, watch };
}

test.describe('every dispatch screen, at the verified widths', () => {
  for (const { width, height } of VIEWPORTS) {
    for (const screen of SCREENS) {
      // Break caught: a screen that clips, scrolls sideways, fails contrast with layout, has an unlabelled control, loses its heading or asks the API for what no screen should.
      test(`${screen.name} has no WCAG 2.2 A or AA violation and no sideways scrolling at ${String(width)} px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height });
        const { api, watch } = await reach(page, screen);

        expect(await wcagViolations(page)).toEqual([]);
        expect(await overflowOf(page)).toBeLessThanOrEqual(0);
        await expectNoTableScrollsSideways(page);
        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
        expect(api.unexpected).toEqual([]);
        expect(watch.problems).toEqual([]);
      });
    }
  }
});

test.describe('what no dispatch screen draws', () => {
  for (const screen of SCREENS.filter((one) => one.dialsANumber === undefined)) {
    // Break caught: a staff read carries each recipient's number in full, and a screen that drew it would show it to everyone who can read the list.
    test(`${screen.name} draws no recipient's number in full`, async ({ page }) => {
      await reach(page, screen);

      const text = (await page.locator('body').innerText()).replace(/[\s-]/g, '');
      expect(text).not.toMatch(A_NUMBER_IN_FULL);
    });
  }

  // Break caught: a control that starts the run from the officer's screen. The rider starts a run on their own device, whoever else holds the keys of the dispatch.
  test('a run’s page offers no way to start the run, even to an officer who holds every key of the dispatch', async ({
    page,
  }) => {
    await reach(page, screenNamed('a run’s page'));

    const main = page.getByRole('main');
    // The page does offer acts to this officer, so that the absence of a start is the page's and not an empty screen's.
    expect(await main.getByRole('button').count()).toBeGreaterThan(0);
    await expect(main.getByRole('button', { name: /start/i })).toHaveCount(0);
    await expect(main.getByRole('link', { name: /start/i })).toHaveCount(0);
  });
});

test.describe('the number of a recipient', () => {
  // Break caught: a queue that draws more of a number than its end.
  test('is drawn on the queue by its end only', async ({ page }) => {
    await reach(page, screenNamed('the queue of the calls'));

    await expect(page.getByText('+233 ***** 567').first()).toBeVisible();
  });

  // Break caught: the number to dial missing where the officer needs it, on the record of the call.
  test('is drawn in full on the record of the call, the one place that dials it', async ({
    page,
  }) => {
    await reach(page, screenNamed('one parcel’s call'));

    const text = (await page.locator('body').innerText()).replace(/[\s-]/g, '');
    expect(text).toMatch(/\+?233240123567/);
  });
});

/**
 * **The acts of the dispatch screens, with a stateful stand-in of the API** (`support/dispatch-acts-api.ts`; Batch 10, B9-09). What the reads above cannot show: what a page SENDS (the headers an act declares, the
 * body it builds, the version and the token it names), what it reads AGAIN afterwards, and what it draws of the answer. **The stand-in is evidence of the pages, never of the API's judgement**: that a place is
 * accepted by rule is a scenario the test chooses (the real rule is proved by `place-agreement.db.test.ts`), the approval's key is the fixture session's (no real bundle holds it), and nothing here starts a run.
 */
const callers: DispatchWorld = { hub: HUBS.calls, permissions: KEYS.calls };

/** The header of the page of a record: its code and, beside it, where it stands (the radio labelled *Confirmed* in the form is not a status). */
const statusOf = (page: Page) =>
  page.getByRole('heading', { level: 1, name: 'ACC-OR-7KQ2MZ' }).locator('xpath=..');

test.describe('a call that changes the place', () => {
  async function reachCall(page: Page, options: ActsOptions) {
    const watch = watchPage(page);
    const api = await stubDispatchApi(page, callers);
    const acts = await stubDispatchActs(page, api, options);
    await page.goto(`/pre-dispatch-confirmation/${ORDER_A}`);
    await expect(page.getByRole('heading', { level: 1, name: 'ACC-OR-7KQ2MZ' })).toBeVisible();
    await expect(page.getByText('No answer').first()).toBeVisible();
    return { api, acts, watch };
  }

  async function giveAnotherAddress(page: Page): Promise<void> {
    await page.getByRole('radio', { name: 'Gave another address' }).check();
    await page.getByLabel('The address they gave').fill('Office Tower, fourth floor');
    await page.getByLabel('The amount the recipient was told, in cedis').fill('35.00');
    // A quote is not a consent: the figure is sent as agreed only with the officer's yes (Batch 13, B2).
    await page.getByRole('radio', { name: 'Yes, they agreed to pay it' }).check();
    await page.getByLabel('The place they agreed can be reached on the day’s route').check();
    await page.getByRole('button', { name: 'Record the call' }).click();
  }

  // Break caught (B9-01): the address sent without the agreement that settled it (so that Ops is asked again for what the recipient agreed), an amount that is not whole pesewas, a time promised, or a page
  // that draws something other than what the API answered.
  test('is sent with the place and the agreement of the one call, and the page draws the answer', async ({
    page,
  }) => {
    const { api, acts, watch } = await reachCall(page, { callAnswer: 'confirms-the-place' });
    const contactsBefore = acts.reads.filter((read) => read.endsWith('/contacts')).length;

    await giveAnotherAddress(page);

    await expect(page.getByText('The call is recorded.')).toBeVisible();
    expect(acts.writes).toHaveLength(1);
    const [write] = acts.writes;
    expect(write?.method).toBe('POST');
    expect(write?.path).toBe(`/orders/${ORDER_A}/confirmation/attempts`);
    expect(write?.idempotencyKey ?? '').not.toBe('');
    expect(write?.body).toEqual({
      contact_version: VERSION_A,
      outcome: 'address_correction',
      corrected_address: { address: 'Office Tower, fourth floor' },
      agreement: { agreed_by: 'RECIPIENT', route_workable: true, amount_due_minor: 3500 },
    });
    // The contacts are read again after the call, and the record drawn is the one the API answered: the place applied and the parcel confirmed.
    await expect
      .poll(() => acts.reads.filter((read) => read.endsWith('/contacts')).length)
      .toBeGreaterThan(contactsBefore);
    await expect(page.getByText('Office Tower, fourth floor').first()).toBeVisible();
    await expect(statusOf(page)).toContainText('Confirmed');
    expect(acts.breaches).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a page that draws the place as accepted because the officer asked for it. Whether the agreement settles the change is the API's: here it waits for Ops, and the page says the parcel is still
  // held and shows the old place.
  test('is drawn as still waiting when the API says the place waits for Ops', async ({ page }) => {
    const { acts } = await reachCall(page, { callAnswer: 'waits-for-ops' });

    await giveAnotherAddress(page);

    await expect(page.getByText('The call is recorded.')).toBeVisible();
    expect(acts.writes).toHaveLength(1);
    await expect(page.getByText('12 Palm Road, Accra').first()).toBeVisible();
    await expect(page.getByText('Office Tower, fourth floor')).toHaveCount(0);
    await expect(statusOf(page)).toContainText('Details to correct');
    await expect(statusOf(page)).not.toContainText('Confirmed');
  });

  // Break caught (B9-02): a lost answer sent as a second act (a second call recorded) or under another key.
  test('is the same act when its answer is lost and the officer tries again: one key, one call', async ({
    page,
  }) => {
    const { acts, api } = await reachCall(page, {
      callAnswer: 'confirms-the-place',
      loseTheFirstAnswerOfTheCall: true,
    });

    await giveAnotherAddress(page);
    await page.getByRole('button', { name: 'Try again' }).click();

    await expect(page.getByText('The call is recorded.')).toBeVisible();
    expect(acts.writes).toHaveLength(2);
    expect(acts.writes[1]?.idempotencyKey).toBe(acts.writes[0]?.idempotencyKey);
    expect(acts.writes[1]?.body).toEqual(acts.writes[0]?.body);
    // The act was done once: the stand-in answered the second send from the first.
    expect(acts.applied).toEqual([`POST /orders/${ORDER_A}/confirmation/attempts`]);
    expect(acts.breaches).toEqual([]);
    expect(api.unexpected).toEqual([]);
  });
});

const dispatchers: DispatchWorld = { hub: HUBS.run, permissions: KEYS.dispatcher };
/** Every request to the API a run's page made, as `METHOD path`, from the stand-in of the reads that lists them all. */
const runReads = (acts: { reads: readonly string[] }): number =>
  acts.reads.filter((read) => read === `GET /delivery-runs/${RUN_ID}`).length;

test.describe('a run edited, reviewed and approved', () => {
  async function reachRun(page: Page, options: ActsOptions, world: DispatchWorld = dispatchers) {
    const watch = watchPage(page);
    const api = await stubDispatchApi(page, world);
    const acts = await stubDispatchActs(page, api, options);
    await page.goto(`/delivery-runs/${RUN_ID}`);
    await expect(page.getByRole('heading', { level: 1, name: 'ACC-DR-7KQ2MZ' })).toBeVisible();
    await expect(page.getByText('Kofi Rider').first()).toBeVisible();
    return { api, acts, watch };
  }

  // Break caught (B9-03, B9-04): an edit whose smaller answer is written over the review (so that "nothing blocks" is read where nothing was read), an approval sent with the token the officer saw before the
  // edit, or on the version before it.
  test('takes a parcel off, reads the review again, and approves the load that was then shown', async ({
    page,
  }) => {
    const { api, acts, watch } = await reachRun(page, { runStart: 'blocked-draft' });
    // What blocks the approval is in front of the officer and the approval is not offered.
    await expect(page.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    const readsBefore = runReads(acts);

    await page.getByRole('checkbox', { name: 'Select TM-255' }).check();
    await page.getByRole('button', { name: 'Take 1 off the run' }).click();
    const takeOff = page.getByRole('alertdialog');
    await takeOff.getByRole('combobox').selectOption({ label: 'The parcel is not ready' });
    await takeOff.getByRole('button', { name: 'Take off' }).click();

    // The edit was sent on the version the officer read, under a key, naming the parcel and the reason.
    await expect.poll(() => acts.writes.length).toBe(1);
    expect(acts.writes[0]).toMatchObject({
      method: 'POST',
      path: `/delivery-runs/${RUN_ID}/remove-stop`,
      ifMatch: '"run-1"',
      body: { stop_ids: [STOP.b], reason_code: 'PARCEL_NOT_READY' },
    });
    expect(acts.writes[0]?.idempotencyKey ?? '').not.toBe('');
    // The answer of an edit does not carry the review, so the run is read again, and only then is a decision offered.
    await expect.poll(() => runReads(acts)).toBeGreaterThan(readsBefore);
    await expect(page.getByRole('button', { name: 'Approve the load' })).toBeEnabled();

    await page.getByRole('button', { name: 'Approve the load' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Approve the load' }).click();

    await expect.poll(() => acts.writes.length).toBe(2);
    expect(acts.writes[1]).toMatchObject({
      method: 'POST',
      path: `/delivery-runs/${RUN_ID}/approve-load`,
      ifMatch: '"run-2"',
      body: { review_token: 'token-2' },
    });
    await expect(
      page.getByText(
        'The load is approved. The hub keeps the parcels until the rider acknowledges them.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByRole('main').getByText('Approved').first()).toBeVisible();
    // The approval does not start the run.
    await expect(page.getByRole('main').getByRole('button', { name: /start/i })).toHaveCount(0);
    expect(acts.breaches).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a session without the key of the approval offered the approval, the receipt or the recall, or an act sent from its screen.
  test('offers a session without the key of the approval none of the acts of the load', async ({
    page,
  }) => {
    const { acts } = await reachRun(
      page,
      { runStart: 'approved-draft' },
      {
        hub: HUBS.run,
        permissions: KEYS.planner,
      },
    );

    await expect(page.getByRole('main').getByText('Approved').first()).toBeVisible();
    for (const name of [
      'Approve the load',
      'Withdraw the approval',
      'Record the receipt for the rider',
      'Open the recall',
    ]) {
      await expect(page.getByRole('button', { name })).toHaveCount(0);
    }
    expect(acts.writes).toEqual([]);
  });
});

test.describe('a load received for the rider and recalled', () => {
  // Break caught: a receipt recorded without the rider's own word, on an approval or a token other than the load's, or one that starts the run; a recall that sends a key it does not take or a version it was
  // not shown.
  test('is recorded on the rider’s direct word, then recalled before the start, and nothing starts the run', async ({
    page,
  }) => {
    const watch = watchPage(page);
    const api = await stubDispatchApi(page, dispatchers);
    const acts = await stubDispatchActs(page, api, { runStart: 'approved-draft' });
    await page.goto(`/delivery-runs/${RUN_ID}`);
    await expect(page.getByRole('heading', { level: 1, name: 'ACC-DR-7KQ2MZ' })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Record the receipt for the rider' }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Record the receipt for the rider' }).click();
    const receipt = page.getByRole('alertdialog');
    await receipt.getByRole('radio', { name: 'The rider told me in person' }).check();
    await receipt.getByRole('radio', { name: 'Their connection was lost' }).check();
    await receipt
      .getByRole('checkbox', {
        name: 'The rider told me directly that these exact parcels are in their hands',
      })
      .check();
    await receipt.getByRole('button', { name: 'Record the receipt' }).click();

    await expect.poll(() => acts.writes.length).toBe(1);
    expect(acts.writes[0]).toMatchObject({
      method: 'POST',
      path: `/delivery-runs/${RUN_ID}/record-receipt`,
      ifMatch: '"run-1"',
      body: {
        approval_id: APPROVAL_ID,
        review_token: 'token-2',
        confirmation_method: 'IN_PERSON',
        reason: 'CONNECTIVITY_LOSS',
      },
    });
    expect(acts.writes[0]?.idempotencyKey ?? '').not.toBe('');
    await expect(page.getByText('The receipt is recorded.')).toBeVisible();
    await expect(page.getByText('Received', { exact: false }).first()).toBeVisible();
    await expect(page.getByText('only the rider starts the run', { exact: false })).toBeVisible();

    // The recall, before the start: the version it was shown and no key (the version moves with the recall).
    await page.getByRole('button', { name: 'Open the recall' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Recall the load' }).click();

    await expect.poll(() => acts.writes.length).toBe(2);
    expect(acts.writes[1]).toMatchObject({
      method: 'POST',
      path: `/delivery-runs/${RUN_ID}/recall-load`,
      ifMatch: '"run-2"',
    });
    expect(acts.writes[1]?.idempotencyKey).toBeUndefined();
    await expect(page.getByText('Recalled', { exact: false }).first()).toBeVisible();
    // No start anywhere on the page, before, between or after.
    await expect(page.getByRole('main').getByRole('button', { name: /start/i })).toHaveCount(0);
    await expect(page.getByRole('main').getByRole('link', { name: /start/i })).toHaveCount(0);
    expect(acts.breaches).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

/**
 * **The two screens of an order's place and day** (SLICE-002, E5, R7 and R8), against the same stateful stand-in: the stand-in keeps the headers the API declares for each act (a key, the version of the
 * list last given) and answers a decision or a revision as a scenario the TEST chooses (the real rules are the API's, proved by its database tests: `place-agreement`, `delivery-reschedule-release`,
 * `hub-terms-change`). It is evidence of what the pages send, read again and draw. A session's authority is the fixture session's.
 */
const orderDay: DispatchWorld = { hub: HUBS.calls, permissions: KEYS.orderDay };
const orderDayReader: DispatchWorld = { hub: HUBS.calls, permissions: KEYS.orderDayReader };
/** An officer who may also ask for a day that changes the price: the order's items and repricing beside the price. */
const askWorld: DispatchWorld = {
  hub: HUBS.calls,
  permissions: [...KEYS.orderDay, 'hub.intake.itemize', 'pricing.reprice.request'],
};
const LOCATION_PATH = `/orders/${LOCATION_ORDER_ID}/delivery-location-change`;
const listReads = (acts: { reads: readonly string[] }, path: string): number =>
  acts.reads.filter((read) => read === `GET ${path}`).length;

test.describe('a changed place, decided by Ops', () => {
  async function reachPlace(
    page: Page,
    options: ActsOptions,
    world: DispatchWorld = orderDay,
    path: string = LOCATION_PATH,
  ) {
    const watch = watchPage(page);
    const api = await stubDispatchApi(page, world);
    const acts = await stubDispatchActs(page, api, options);
    await page.goto(path);
    return { api, acts, watch };
  }
  const waiting = { orderId: LOCATION_ORDER_ID, requests: [locationChange()] };
  const heading = (page: Page) =>
    page.getByRole('heading', { level: 1, name: 'Requests to change the place' });

  // Break caught (B10-08): a page of a changed place that names no order, or names it by anything but the order's own read.
  test('names the order by its own read, in the header and in the question of a decision', async ({
    page,
  }) => {
    await reachPlace(page, { locations: { ...waiting, accept: 'accepts' } });
    await expect(heading(page)).toBeVisible();
    await expect(page.getByText('Order ACC-OR-7KQ2MZ.', { exact: false }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Accept this place' }).click();
    await expect(
      page.getByRole('alertdialog').getByText('This is about order ACC-OR-7KQ2MZ.'),
    ).toBeVisible();
  });

  // Break caught: the place asked for drawn instead of the original, an acceptance sent on a version other than the list's, a key missing, or an outcome drawn that the API did not answer.
  test('accepts the place on the version of the list that was read, keeps the original beside it and reads the list again', async ({
    page,
  }) => {
    const { api, acts, watch } = await reachPlace(page, {
      locations: { ...waiting, accept: 'accepts' },
    });
    await expect(heading(page)).toBeVisible();
    await expect(page.getByText('12 Palm Road, Osu, Accra').first()).toBeVisible();
    await expect(page.getByText('4 Cedar Lane, Labone, Accra').first()).toBeVisible();
    const readsBefore = listReads(acts, LOCATION_PATH);

    await page.getByRole('button', { name: 'Accept this place' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Accept this place' }).click();

    await expect.poll(() => acts.writes.length).toBe(1);
    expect(acts.writes[0]).toMatchObject({
      method: 'PUT',
      path: LOCATION_PATH,
      ifMatch: '"loc-list-v1"',
      body: { request_id: REQUEST_A, decision: 'ACCEPT' },
    });
    expect(acts.writes[0]?.idempotencyKey ?? '').not.toBe('');
    await expect(
      page.getByText('Accepted. The place that was asked for is now the place of this order.'),
    ).toBeVisible();
    // The list is read again and tells the outcome; the original place is still on the page.
    await expect.poll(() => listReads(acts, LOCATION_PATH)).toBeGreaterThan(readsBefore);
    await expect(page.getByText('Accepted by an officer', { exact: false }).first()).toBeVisible();
    await expect(page.getByText('12 Palm Road, Osu, Accra').first()).toBeVisible();
    expect(acts.breaches).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a decline sent without its note, or one that overwrites the original place on the screen.
  test('declines the place with a note, and the original destination stays', async ({ page }) => {
    const { acts } = await reachPlace(page, { locations: waiting });
    await expect(heading(page)).toBeVisible();

    await page.getByRole('button', { name: 'Decline this place' }).click();
    const question = page.getByRole('alertdialog');
    await question
      .getByLabel('Why it is declined')
      .fill('The recipient asked for the old place again.');
    await question.getByRole('button', { name: 'Decline this place' }).click();

    await expect.poll(() => acts.writes.length).toBe(1);
    expect(acts.writes[0]?.body).toEqual({
      request_id: REQUEST_A,
      decision: 'DECLINE',
      note: 'The recipient asked for the old place again.',
    });
    await expect(
      page.getByText(
        'Declined. The order keeps the place it had, and the parcel goes back to be called.',
      ),
    ).toBeVisible();
    await expect(page.getByText('12 Palm Road, Osu, Accra').first()).toBeVisible();
    expect(acts.breaches).toEqual([]);
  });

  // Break caught: a price change decided here (it is the order's change of terms, with a maker and a checker), or a refusal that leaves the officer with no next act.
  test('refers a place that needs a change of terms to the order and decides nothing', async ({
    page,
  }) => {
    const { acts } = await reachPlace(page, {
      locations: { ...waiting, accept: 'needs-terms-change' },
    });
    await expect(heading(page)).toBeVisible();

    await page.getByRole('button', { name: 'Accept this place' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Accept this place' }).click();

    await expect(
      page.getByText('the order’s terms would have to change', { exact: false }).first(),
    ).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Open the order to ask for the change' }).first(),
    ).toHaveAttribute('href', `/orders/${LOCATION_ORDER_ID}`);
    expect(acts.applied).toEqual([]);
    expect(acts.breaches).toEqual([]);
  });

  // Break caught: an exact same-day agreement that the call applied shown as waiting for Ops, the officer offered a decision (and a second call) the rule already made, or "nobody is rung again" told of a place
  // applied by Ops alone while the rider still owes the call of the delivery day (B10-07).
  test('shows a place the call applied by rule, says no repeat call is needed to confirm it and that the rider’s own call is separate, and offers no decision', async ({
    page,
  }) => {
    const { acts } = await reachPlace(page, {
      locations: { orderId: LOCATION_ORDER_ID, requests: [appliedByRule()] },
    });
    await expect(heading(page)).toBeVisible();

    await expect(
      page.getByText('No repeat call is needed to confirm this change', { exact: false }).first(),
    ).toBeVisible();
    await expect(
      page.getByText('A separate requirement: the rider’s own call on the day of delivery', {
        exact: false,
      }),
    ).toBeVisible();
    await expect(page.getByText('nobody is rung', { exact: false })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'See the call' })).toHaveAttribute(
      'href',
      `/pre-dispatch-confirmation/${LOCATION_ORDER_ID}`,
    );
    await expect(page.getByRole('button', { name: 'Accept this place' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Decline this place' })).toHaveCount(0);
    expect(acts.writes).toEqual([]);
  });

  // Break caught: an act offered to a session that holds no key of the calls, or a write sent from its screen.
  test('offers a session that only reads no decision and sends none', async ({ page }) => {
    const { acts } = await reachPlace(page, { locations: waiting }, orderDayReader);
    await expect(heading(page)).toBeVisible();
    await expect(page.getByText('4 Cedar Lane, Labone, Accra').first()).toBeVisible();

    await expect(page.getByRole('button', { name: 'Accept this place' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Decline this place' })).toHaveCount(0);
    expect(acts.writes).toEqual([]);
  });

  // Break caught: the list read by a session that may not see the calls.
  test('refuses a session that may not read the requests, and reads nothing', async ({ page }) => {
    const { acts } = await reachPlace(
      page,
      { locations: waiting },
      { hub: HUBS.calls, permissions: ['delivery.read'] },
    );

    await expect(
      page.getByText('can’t see the calls to recipients', { exact: false }),
    ).toBeVisible();
    expect(listReads(acts, LOCATION_PATH)).toBe(0);
    expect(acts.writes).toEqual([]);
  });

  // Break caught: a lost answer sent as a second decision.
  test('is the same decision when its answer is lost and the officer tries again: one key, one act', async ({
    page,
  }) => {
    const { acts } = await reachPlace(page, {
      locations: { ...waiting, accept: 'accepts' },
      loseTheFirstAnswerOf: 'decision',
    });
    await expect(heading(page)).toBeVisible();

    await page.getByRole('button', { name: 'Accept this place' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Accept this place' }).click();
    await page.getByRole('button', { name: 'Try again' }).click();

    await expect(
      page.getByText('Accepted. The place that was asked for is now the place of this order.'),
    ).toBeVisible();
    expect(acts.writes).toHaveLength(2);
    expect(acts.writes[1]?.idempotencyKey).toBe(acts.writes[0]?.idempotencyKey);
    expect(acts.writes[1]?.body).toEqual(acts.writes[0]?.body);
    expect(acts.applied).toEqual([`PUT ${LOCATION_PATH}`]);
    expect(acts.breaches).toEqual([]);
  });
});

test.describe('the days an order is promised for', () => {
  const COMMITMENT_PATH = `/orders/${ORDER.a}/delivery-commitment`;
  async function reachDays(page: Page, options: ActsOptions, world: DispatchWorld = orderDay) {
    const watch = watchPage(page);
    const api = await stubDispatchApi(page, world);
    const acts = await stubDispatchActs(page, api, options);
    await page.goto(COMMITMENT_PATH);
    await expect(page.getByRole('heading', { level: 1, name: 'The days promised' })).toBeVisible();
    return { api, acts, watch };
  }
  const oneDay = {
    commitments: { orderId: ORDER.a, promises: ONE_PROMISE, answer: 'applies' as const },
  };
  async function moveTo(page: Page, day: string): Promise<void> {
    await page.getByRole('textbox', { name: /The new day/ }).fill(day);
    await page.getByRole('radio', { name: 'The recipient' }).check();
    await page
      .getByRole('combobox', { name: 'Why the day is moved' })
      .selectOption({ label: 'The recipient asked for another day' });
    await page.getByRole('main').getByRole('button', { name: 'Move the day' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Move the day' }).click();
  }

  // Break caught: a day moved with a time in the request, on a version other than the list's, a reason that is not the recipient's, or a page that does not tell what the move did to the call.
  test('moves the day on the recipient’s request, and the parcel leaves the draft of the old day', async ({
    page,
  }) => {
    const { api, acts, watch } = await reachDays(page, {
      commitments: { ...oneDay.commitments, leavesTheDraft: true },
    });
    await expect(page.getByText('1st promise', { exact: false }).first()).toBeVisible();

    await moveTo(page, '28/12/2026');

    await expect.poll(() => acts.writes.length).toBe(1);
    expect(acts.writes[0]).toMatchObject({
      method: 'POST',
      path: COMMITMENT_PATH,
      ifMatch: '"com-list-v1"',
    });
    expect(acts.writes[0]?.idempotencyKey ?? '').not.toBe('');
    // A day, who asked and why: nothing else, and no time.
    expect(acts.writes[0]?.body).toEqual({
      committed_date: '2026-12-28',
      requested_by_party: 'RECIPIENT',
      change_reason_code: 'CUSTOMER_DEFERRED',
    });
    await expect(page.getByText('The order is now promised for Mon 28 Dec 2026.')).toBeVisible();
    await expect(page.getByText('The parcel needs a call for the new day.')).toBeVisible();
    await expect(page.getByText('2nd promise', { exact: false }).first()).toBeVisible();

    // The run the parcel stood on no longer holds it: the stop is taken off with the system's reason, as the API does.
    await page.goto(`/delivery-runs/${RUN_ID}`);
    await expect(page.getByText('Moved to another day').first()).toBeVisible();
    expect(acts.breaches).toEqual([]);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (B10-02): a day that changes the price referred to the order's page (whose only form asks for an address), moved by the revision, asked for on the version of the list of promises, or asked for
  // with a place; or a refusal with no way on for an officer who may ask.
  test('asks for the change of price when the day changes it: a review, the order’s own version, a note, a day and no address, and moves nothing', async ({
    page,
  }) => {
    const { acts } = await reachDays(
      page,
      { commitments: { ...oneDay.commitments, answer: 'price-would-change' } },
      askWorld,
    );
    await moveTo(page, '28/12/2026');
    await expect(page.getByText('That day would change the price', { exact: false })).toBeVisible();
    // The order's page is not the way on from the refusal: it asks for an address. (The page keeps its own link to the order, above its heading, as the way back.)
    const refusal = page.getByRole('alertdialog', { name: 'Move the promised day?' });
    await expect(refusal.getByRole('link', { name: /open the order/i })).toHaveCount(0);
    await expect(
      refusal.getByRole('button', { name: 'Ask for the change of price' }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Ask for the change of price' }).click();
    const question = page.getByRole('alertdialog', { name: 'Ask for a change of price?' });
    await expect(question.getByText('ACC-OR-7KQ2MZ')).toBeVisible();
    await question
      .getByLabel('Note for the senior officer')
      .fill('The recipient is away that Monday');
    await question.getByRole('button', { name: 'Ask a senior officer' }).click();

    await expect(
      page.getByText('Asked. A senior officer will decide.', { exact: false }),
    ).toBeVisible();
    // Two writes: the revision that was refused for the price, and the request for the day, on the order's own version.
    expect(acts.writes).toHaveLength(2);
    expect(acts.writes[1]).toMatchObject({
      method: 'POST',
      path: `/orders/${ORDER.a}/terms-change`,
      ifMatch: '"order-v1"',
    });
    expect(acts.writes[1]?.idempotencyKey ?? '').not.toBe('');
    expect(acts.writes[1]?.body).toEqual({
      committed_date: '2026-12-28',
      requested_by_party: 'RECIPIENT',
      change_reason_code: 'CUSTOMER_DEFERRED',
      note: 'The recipient is away that Monday',
    });
    expect(acts.termsChanges()).toHaveLength(1);
    // Nothing was moved: no promise was added, and the history is as it was.
    await expect(page.getByText('2nd promise', { exact: false })).toHaveCount(0);
    expect(acts.applied).toEqual([`POST /orders/${ORDER.a}/terms-change`]);
    expect(acts.breaches).toEqual([]);
  });

  // Break caught (B10-02): a button for a session that cannot ask, or a dead end that does not say what its account cannot do.
  test('tells a session that may not ask for the change of price what its account cannot do', async ({
    page,
  }) => {
    const { acts } = await reachDays(page, {
      commitments: { ...oneDay.commitments, answer: 'price-would-change' },
    });
    await moveTo(page, '28/12/2026');
    await expect(
      page.getByText(
        'Your account can’t ask for an order to be moved to a day that changes its price',
        {
          exact: false,
        },
      ),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Ask for the change of price' })).toHaveCount(0);
    expect(acts.writes).toHaveLength(1);
  });

  // Break caught: an extension granted from this screen, or no way to the parcels that wait for the Vendor's agreement and a senior decision.
  test('sends a day beyond the window to the held parcels', async ({ page }) => {
    const { acts } = await reachDays(page, {
      commitments: { ...oneDay.commitments, answer: 'beyond-window' },
    });

    await moveTo(page, '28/12/2026');

    await expect(page.getByRole('link', { name: /held parcels/i }).first()).toHaveAttribute(
      'href',
      '/held-parcels',
    );
    expect(acts.applied).toEqual([]);
  });

  // Break caught: the form offered to a session without the key of moving a day, or a write sent from its screen.
  test('offers a session that only reads the history and no way to move the day', async ({
    page,
  }) => {
    const { acts } = await reachDays(page, oneDay, orderDayReader);

    await expect(page.getByText('1st promise', { exact: false }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Move the day' })).toHaveCount(0);
    expect(acts.writes).toEqual([]);
  });

  // Break caught: a lost answer sent as a second move of the day.
  test('is the same move when its answer is lost and the officer tries again: one key, one act', async ({
    page,
  }) => {
    const { acts } = await reachDays(page, { ...oneDay, loseTheFirstAnswerOf: 'revision' });

    await moveTo(page, '28/12/2026');
    await page.getByRole('button', { name: 'Try again' }).click();

    await expect(page.getByText('The order is now promised for Mon 28 Dec 2026.')).toBeVisible();
    expect(acts.writes).toHaveLength(2);
    expect(acts.writes[1]?.idempotencyKey).toBe(acts.writes[0]?.idempotencyKey);
    expect(acts.writes[1]?.body).toEqual(acts.writes[0]?.body);
    expect(acts.applied).toEqual([`POST ${COMMITMENT_PATH}`]);
    expect(acts.breaches).toEqual([]);
  });

  // Break caught (B10-08): a page of the days that names no order, or that names it by anything but the order's own read.
  test('names the order by its own read', async ({ page }) => {
    await reachDays(page, oneDay);
    await expect(page.getByText('Order ACC-OR-7KQ2MZ.', { exact: false }).first()).toBeVisible();
  });

  // Break caught (B10-07, "Original day"): the standard service day told as the first promised day. A day asked for at intake makes the first promise another day than the standard one, and the move says
  // which: the first for the first promise's own day.
  test('tells the first promised day by the first promise, which a day asked for at intake makes another day than the standard service day', async ({
    page,
  }) => {
    const askedAtIntake = promise({
      requested_date: '2026-12-21',
      committed_date: '2026-12-21',
    });
    expect(askedAtIntake.default_date).toBe('2026-12-18');
    await reachDays(page, {
      commitments: { orderId: ORDER.a, promises: [askedAtIntake], answer: 'applies' },
    });
    await expect(page.getByText('Standard service day: Fri 18 Dec 2026.')).toBeVisible();

    await moveTo(page, '28/12/2026');

    await expect(
      page.getByText(
        'Before this it was promised for Mon 21 Dec 2026, and first for Mon 21 Dec 2026.',
      ),
    ).toBeVisible();
    await expect(page.getByText('first for Fri 18 Dec 2026', { exact: false })).toHaveCount(0);
    await expect(page.getByText('First promised day: Mon 21 Dec 2026.')).toBeVisible();
  });

  // Break caught (B10-04): a retry of a move that was done, answered after another officer moved the day again, read as an answer that is not the API's (the officer is left in doubt for ever) or told as the day
  // the order is promised for; or a second move made to get out of the doubt.
  test('tells a move that was done and later replaced as both, reads the days again and shows three promises with the last in force, and moves nothing twice', async ({
    page,
  }) => {
    const { acts } = await reachDays(page, {
      commitments: { orderId: ORDER.a, promises: MONDAY_ONLY, answer: 'applies' },
      loseTheFirstAnswerOf: 'revision',
    });
    // Officer A moves Monday to Tuesday, and the answer is lost on its way back.
    await moveTo(page, '22/12/2026');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    // Officer B then moves the day again, to Wednesday.
    acts.anotherOfficerMoves('2026-12-23');
    // A sends the same request again: the same key, the same body, the version A first read.
    await page.getByRole('button', { name: 'Try again' }).click();

    await expect(
      page.getByText('Your move to Tue 22 Dec 2026 was recorded: the first request did succeed.'),
    ).toBeVisible();
    await expect(page.getByText('The order is promised for Wed 23 Dec 2026 now.')).toBeVisible();
    await expect(page.getByText(/^The order is now promised for/)).toHaveCount(0);
    await expect(page.getByText(/(1st|2nd|3rd) promise: /)).toHaveCount(3);
    // The same request, once: A sent it twice and it was done once; B's move is the second act, and there is no third.
    expect(acts.writes).toHaveLength(2);
    expect(acts.writes[1]?.idempotencyKey).toBe(acts.writes[0]?.idempotencyKey);
    expect(acts.writes[1]?.ifMatch).toBe(acts.writes[0]?.ifMatch);
    expect(acts.writes[1]?.body).toEqual(acts.writes[0]?.body);
    expect(acts.applied).toEqual([`POST ${COMMITMENT_PATH}`, `POST ${COMMITMENT_PATH}`]);
    expect(acts.promises().map((each) => each.committed_date)).toEqual([
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
    ]);
    expect(acts.breaches).toEqual([]);
  });

  // Break caught (B10-04): a failed read of the history after such a retry that states the stale day, or offers a second move, or has no way to read again.
  test('offers a read again and nothing else when the days promised cannot be read after such a retry, and recovers', async ({
    page,
  }) => {
    const { acts } = await reachDays(page, {
      commitments: {
        orderId: ORDER.a,
        promises: MONDAY_ONLY,
        answer: 'applies',
        historyReadsThatFail: [2],
      },
      loseTheFirstAnswerOf: 'revision',
    });
    await moveTo(page, '22/12/2026');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    acts.anotherOfficerMoves('2026-12-23');
    await page.getByRole('button', { name: 'Try again' }).click();

    await expect(
      page.getByText('The days promised could not be read just now', { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Move the day' })).toHaveCount(0);
    await expect(page.getByText(/Promised for/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Read the days again' })).toBeVisible();
    expect(acts.writes).toHaveLength(2);

    await page.getByRole('button', { name: 'Read the days again' }).click();

    await expect(page.getByText('The order is promised for Wed 23 Dec 2026 now.')).toBeVisible();
    await expect(page.getByText(/(1st|2nd|3rd) promise: /)).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'Move the day' })).toBeVisible();
    expect(acts.writes).toHaveLength(2);
    expect(acts.applied).toEqual([`POST ${COMMITMENT_PATH}`, `POST ${COMMITMENT_PATH}`]);
  });
});
