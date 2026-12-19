import type { Page } from '@playwright/test';

import { ORDER_A, VERSION_A } from '../../src/test-support/confirmation-data';
import { APPROVAL_ID, RUN_ID, STOP } from '../../src/test-support/run-data';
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
