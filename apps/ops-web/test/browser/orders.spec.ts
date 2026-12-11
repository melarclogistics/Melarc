import type { Locator, Page } from '@playwright/test';

import { MANIFEST_ID } from '../../src/test-support/manifest-fixture';
import { expect, test } from './support/guarded-test';
import {
  finishCheckIn,
  IDS,
  parcelIdOf,
  photoIdOf,
  storedOrder,
  stubOrdersApi,
  world,
  writeOffMissing,
  type OrdersApi,
  type ParcelState,
  type World,
} from './support/orders-api';
import { watchPage, wcagViolations } from './support/page';
import { menuEntry } from './support/shell';
import { expectNoTableScrollsSideways } from './support/tables';

/**
 * The order screens (S1.40) in a real browser: from the queue of the vendors with orders to make to the first order (the price is beside the form by itself, and the one save is at that price), a price that changes
 * while the officer looks, a double tap at each point where a price appears or changes, the close of a vendor and its summary, a change of an order that is not confirmed, and a request to change who pays with the
 * checker's decision. What jsdom cannot show is here: the layout at the verified widths with axe (WCAG 2.2 A and AA), no sideways scrolling at 320 px, the form by keyboard alone, and the picture beside the form
 * really drawn.
 *
 * **The API is a stateful stand-in that keeps what the API keeps** (`support/orders-api.ts`): the vendor's version moves when its state does and not with each order, so a save on an older read is refused; the price
 * is the stand-in's server's and the page sends none (a save is on the digest of the terms that were read, and a price that changed meanwhile answers the terms as they are now); a key makes an order once; a change
 * of who pays is a request a checker decides. Every request is recorded as the browser sent it.
 *
 * The same file runs against the production build and against the development server (strict mode runs every effect twice).
 */
const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 320, height: 640 },
] as const;

const VENDOR = IDS.vendor;
const ORDERS = `/intakes/${VENDOR}/orders`;
const NEW_ORDER = `${ORDERS}/new`;
const FIRST = storedOrder(1);
const EARLY_ID = storedOrder(2).id;
const CORRECTION_ID = '0f0f0f0f-0000-4000-8000-000000000001';
const DIAGNOSTIC = 'Diagnostic text that must never reach a screen.';
/** D-S7-2: a press in the moment after the price changed at the save is ignored (about 600 ms); a press that is meant comes after it. */
const GUARD_WAIT_MS = 750;

async function open(
  page: Page,
  path: string,
  setup: Partial<World> = {},
): Promise<{ api: OrdersApi; watch: ReturnType<typeof watchPage> }> {
  const watch = watchPage(page);
  const api = await stubOrdersApi(page, world(setup));
  await page.goto(path);
  return { api, watch };
}

/** The requests the page made to one operation. */
const made = (api: OrdersApi, method: string, path: string) =>
  api.calls.filter((call) => call.method === method && call.path === `/api/v1${path}`);

/** Goes to a control with the Tab key, as a person does, and fails if it is not reached within a few presses (never by focusing it from the script: the review of 499399c). */
async function tabTo(page: Page, target: Locator, presses = 16): Promise<void> {
  for (let step = 0; step < presses; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

/** What the officer knows of the parcel in front of them, and the size they judge it to be. */
async function fillIn(page: Page, size = 'Medium'): Promise<void> {
  await page.getByLabel('Recipient’s name').fill('Kofi Asante');
  await page.getByLabel('Recipient’s phone').fill('024 765 4321');
  await page.getByLabel('Delivery address').fill('7 Spintex Road, near the mall');
  await page.getByRole('radio', { name: size }).check();
}

/**
 * The save, pressed the way a person presses it: after the moment in which a press is ignored has passed. A price that has just appeared (D-S7-2, OB-S1-170a) opens it, so that the second tap of a double tap that
 * straddles the moment the price appears saves nothing; a person who looks at the price and then presses is after it.
 */
async function pressSave(page: Page, name: string | RegExp): Promise<void> {
  const save = page.getByRole('button', { name });
  await expect(save).toBeVisible();
  await page.waitForTimeout(GUARD_WAIT_MS);
  await save.click();
}

const overflowOf = (page: Page): Promise<number> =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

/** The controls whose content is wider than the control: a label cut off. */
function clippedControls(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('button, input, select, textarea')]
      .filter((element) => element.getClientRects().length > 0)
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .map((element) => element.getAttribute('aria-label') ?? element.textContent),
  );
}

test.describe('making the orders of a vendor', () => {
  // Break caught: a vendor that cannot be found again from the queue, an order form that works the price out itself, a price that is not there for the officer to read before the one save, a save with no key or no
  // version, or a parcel without its photo.
  test('from the queue to a saved order: the price is beside the form by itself, and the save is on the terms that were read', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/orders-to-make');
    await expect(page.getByRole('heading', { level: 1, name: 'Orders to make' })).toBeVisible();
    // The vendor's name is the link to its orders: a row opens the page it leads to, with no panel between (item 16 of the review of 23 November 2026).
    await page.getByRole('link', { name: 'Kente Crafts' }).click();

    await expect(page).toHaveURL(ORDERS);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Orders for Kente Crafts' }),
    ).toBeVisible();
    // The work that is really left: three parcels need an order, as the server counted.
    const rows = page.getByRole('table', { name: 'Parcels and orders' });
    await expect(rows.getByText('Parcel 1')).toBeVisible();
    await expect(rows.getByText('Parcel 3')).toBeVisible();
    await expect(
      page.getByText('Need an order', { exact: true }).locator('xpath=following-sibling::*[1]'),
    ).toHaveText('3');

    await page.getByRole('link', { name: 'Make the next order' }).click();
    // The form opens on the first parcel that needs an order, which the address names.
    await expect(page).toHaveURL(new RegExp(`${NEW_ORDER}\\?parcel=[0-9a-f-]{36}$`));
    await expect(
      page.getByRole('heading', { level: 1, name: 'Make an order for parcel 1' }),
    ).toBeVisible();
    // The parcel's photo is beside the form, drawn from the page's own origin.
    await expect.poll(() => api.images.length).toBeGreaterThan(0);

    await fillIn(page);
    // The price comes by itself, a moment after the last key, beside the form; the one save says it, and a line above it says what was typed.
    const saveAt = page.getByRole('button', { name: 'Save the order at GH₵40.00' });
    await expect(saveAt).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'The price' })).toBeVisible();
    await expect(page.getByText('GH₵40.00').first()).toBeVisible();
    await expect(
      page.getByText(/Kofi Asante · 024 765 4321 · 7 Spintex Road, near the mall · Medium/),
    ).toBeVisible();
    // Nothing is saved until the officer presses the save, and what was sent to price carries no price of the page's own.
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders`)).toHaveLength(0);
    const preview = made(api, 'POST', `/hub-intakes/${VENDOR}/orders/preview`).at(-1)
      ?.body as Record<string, unknown>;
    expect(preview).toMatchObject({ size_class: 'MEDIUM', lane: 'DOORSTEP' });
    for (const never of ['price', 'total', 'zone', 'locked_price', 'reviewed_terms'])
      expect(preview).not.toHaveProperty(never);

    await pressSave(page, 'Save the order at GH₵40.00');
    await expect(page.getByText(/^Order ACC-OR-2CD3FG is saved\.$/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Make the next order' })).toBeVisible();

    const save = made(api, 'POST', `/hub-intakes/${VENDOR}/orders`)[0];
    expect(save?.ifMatch).toBe('"v1"');
    expect(save?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(save?.body).toMatchObject({
      size_class: 'MEDIUM',
      reviewed_terms: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(api.world.orders).toHaveLength(1);
    // The first order moved the vendor from ready to being worked.
    expect(api.world.vendorState).toBe('ITEMIZING');
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: an order saved at a price the officer did not read; the earlier figure lost; a second save that does not name the new figure; the focus left where the new figure is not read; an order made twice.
  test('a price that changed while the officer looked is shown beside the old one and saved again at the new figure', async ({
    page,
  }) => {
    const { api, watch } = await open(page, NEW_ORDER, { repriceOnce: 4500 });
    await fillIn(page);
    await pressSave(page, 'Save the order at GH₵40.00');

    const alert = page
      .getByRole('alert')
      .filter({ hasText: 'The terms changed while you were looking' });
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('Price: GH₵40.00 before, GH₵45.00 now.');
    expect(api.world.orders).toHaveLength(0);
    // The save is now a button of its own that says the new figure, and the focus is on the price beside the form, so that the new figure is read before it is pressed.
    const again = page.getByRole('button', { name: 'Save at GH₵45.00' });
    await expect(again).toBeVisible();
    await expect(page.locator('.orders-price__body')).toBeFocused();
    await page.waitForTimeout(GUARD_WAIT_MS);
    await again.click();

    await expect(page.getByText(/^Order ACC-OR-2CD3FG is saved\.$/)).toBeVisible();
    // Two saves were sent (the first refused with the terms as they now are), one order was made, and what the officer typed was never asked for again.
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders`)).toHaveLength(2);
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders/preview`)).toHaveLength(1);
    expect(api.world.orders).toHaveLength(1);
    expect(api.world.orders[0]?.price).toBe(4500);
    expect(api.unexpected).toEqual([]);
    // The refusal that carried the new terms is the one answer of 409 this test expects (the browser logs it as a failed resource).
    expect(watch.problems.filter((problem) => !problem.includes('409'))).toEqual([]);
  });

  // Break caught (found by looking at the pictures of Run F, which the checks of text and of axe could not see): the photo and the price put in one cell of the column beside the form, the photo drawn over the top of
  // the price, so that its title and its total were on the page and nowhere to be read.
  for (const viewport of VIEWPORTS) {
    test(`the price beside the form is not covered by the photo, at ${String(viewport.width)} px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      const { api, watch } = await open(page, NEW_ORDER);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Make an order for parcel 1' }),
      ).toBeVisible();
      await fillIn(page);
      await expect(page.getByRole('button', { name: /^Save the order at / })).toBeVisible();
      // A trial click does everything a click does but the press, and fails when another element would receive it: what is drawn over the price is found, and not only what exists.
      await page
        .getByRole('heading', { level: 2, name: 'The price' })
        .click({ trial: true, timeout: 4000 });
      await page.locator('.orders-review__total').click({ trial: true, timeout: 4000 });
      expect(api.unexpected).toEqual([]);
      expect(watch.problems).toEqual([]);
    });
  }

  // Break caught: a form that cannot be completed without a pointer, a save that cannot be reached with the Tab key, or a saved order that leaves the officer to look for what happened.
  test('the form and the save can all be done from the keyboard, and focus follows the officer', async ({
    page,
  }) => {
    const { api, watch } = await open(page, NEW_ORDER);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Make an order for parcel 1' }),
    ).toBeVisible();

    await tabTo(page, page.getByLabel('Recipient’s name'));
    await page.keyboard.type('Kofi Asante');
    await page.keyboard.press('Tab');
    await page.keyboard.type('024 765 4321');
    await page.keyboard.press('Tab');
    await page.keyboard.type('7 Spintex Road, near the mall');
    // The size is a judgement and nothing is chosen for the officer: Tab reaches the group, the arrow keys choose in it.
    await tabTo(page, page.getByRole('radio', { name: 'Small' }));
    await page.keyboard.press('Space');
    await expect(page.getByRole('radio', { name: 'Small' })).toBeChecked();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('radio', { name: 'Medium' })).toBeChecked();

    // The price comes by itself, and the one save is the next stop of the Tab key that matters.
    const save = page.getByRole('button', { name: 'Save the order at GH₵40.00' });
    await expect(save).toBeVisible();
    await tabTo(page, save, 24);
    // The price has just appeared: a press in the moment after it is ignored, so the officer reads it (the keyboard is no quicker than a finger).
    await page.waitForTimeout(GUARD_WAIT_MS);
    await page.keyboard.press('Enter');
    await expect(page.getByText(/^Order ACC-OR-2CD3FG is saved\.$/)).toBeVisible();
    // Focus is on what happened, so that it is read out and the officer is not left on a button that is gone.
    await expect(page.locator('.orders-saved[tabindex="-1"]').first()).toBeFocused();
    expect(api.world.orders).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: the next order made on the version of the vendor read before the first one (the first order moves a vendor from ready to being worked, and the stand-in refuses a save on the older version as the API does, so
  // the officer would be told the vendor changed and asked to check the price again, on the commonest path there is).
  test('every order is made on the vendor as it is when its form opens, and the vendor then has no parcel left to order', async ({
    page,
  }) => {
    const { api } = await open(page, NEW_ORDER);
    await fillIn(page, 'Small');
    await pressSave(page, /^Save the order at /);
    await expect(page.getByText(/^Order ACC-OR-2CD3FG is saved\.$/)).toBeVisible();
    await page.getByRole('link', { name: 'Make the next order' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Make an order for parcel 2' }),
    ).toBeVisible();
    await fillIn(page, 'Medium');
    await pressSave(page, /^Save the order at /);
    await expect(page.getByText(/^Order ACC-OR-4HJ5KM is saved\.$/)).toBeVisible();
    await page.getByRole('link', { name: 'Make the next order' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Make an order for parcel 3' }),
    ).toBeVisible();
    await fillIn(page, 'Large');
    await expect(page.getByText('GH₵50.00').first()).toBeVisible();
    await pressSave(page, 'Save the order at GH₵50.00');
    await expect(page.getByText(/^Order ACC-OR-6NP7QR is saved\.$/)).toBeVisible();

    // Every parcel has its order, and the page leads to the close and not to another order. No save was refused as stale, and no officer was asked to check a price again.
    expect(api.world.orders).toHaveLength(3);
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders`).map((call) => call.ifMatch)).toEqual([
      '"v1"',
      '"v2"',
      '"v2"',
    ]);
    await expect(page.getByText(/This vendor changed while you were working/)).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Close this vendor' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Make the next order' })).toHaveCount(0);
  });
});

/**
 * Two taps of one finger, a moment apart (less than 200 ms), on the place where the control is when the first lands: what a double tap is, and what the review of 23 November 2026 reproduced saving an order that
 * had not been read (the second tap landed on the control that had taken the first one's place). The place is read once, as a finger would find it, and the second tap goes to the same place wherever the control has
 * gone.
 */
async function doubleTap(page: Page, target: Locator, gap = 120): Promise<void> {
  // A finger taps what it can see: the control is brought into view first, and its place is read after that.
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (box === null) throw new Error('the control to tap has no place on the screen');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.click(x, y);
  await page.waitForTimeout(gap);
  await page.mouse.click(x, y);
}

test.describe('a double tap never saves what was not read (D-S7-2, item 2 of the review of 23 November 2026)', () => {
  // Break caught: a double tap on the save of an order that makes the order twice, or a price that changed at the save taken by the second tap of the same finger (the two steps of the old form: the second tap landed on
  // "Confirm the order" in the place of "Check the price", reproduced in Chromium).
  test('at the save, where the price changes under the finger: one refused save, and the second tap saves nothing', async ({
    page,
  }) => {
    const { api, watch } = await open(page, NEW_ORDER, { repriceOnce: 4500 });
    await fillIn(page);
    const save = page.getByRole('button', { name: 'Save the order at GH₵40.00' });
    await expect(save).toBeVisible();
    // The price has been read: the first tap is a press that is meant, and the second is the one that straddles the change.
    await page.waitForTimeout(GUARD_WAIT_MS);

    await doubleTap(page, save);
    // The first tap was refused with the terms as they now are (GH₵45.00), and the button that says the new figure is in the same place: the second tap, 120 ms after the first, did not press it.
    const again = page.getByRole('button', { name: 'Save at GH₵45.00' });
    await expect(again).toBeVisible();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Price: GH₵40.00 before' }),
    ).toBeVisible();
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders`)).toHaveLength(1);
    expect(api.world.orders).toHaveLength(0);

    // A press that is meant, after the figure was read, saves at the new price.
    await page.waitForTimeout(GUARD_WAIT_MS);
    await again.click();
    await expect(page.getByText(/^Order ACC-OR-2CD3FG is saved\.$/)).toBeVisible();
    expect(api.world.orders).toHaveLength(1);
    expect(api.world.orders[0]?.price).toBe(4500);
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders`)).toHaveLength(2);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems.filter((problem) => !problem.includes('409'))).toEqual([]);
  });

  // Break caught: the save pressable while the price is being worked out (a tap on it saves on a price that is not the price of what is on the screen), or a double tap that makes an order twice.
  test('where the price first appears: taps on the button while the price is being checked save nothing', async ({
    page,
  }) => {
    const { api, watch } = await open(page, NEW_ORDER, { previewDelayMs: 900 });
    await fillIn(page);
    const checking = page.getByRole('button', { name: 'Checking the price…' });
    await expect(checking).toBeVisible();
    await expect(checking).toBeDisabled();

    await doubleTap(page, checking);
    // The price arrives (the stand-in is slow on purpose): nothing was saved by the taps, and the save is there for a press that is meant.
    await expect(page.getByRole('button', { name: 'Save the order at GH₵40.00' })).toBeVisible();
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders`)).toHaveLength(0);
    expect(api.world.orders).toHaveLength(0);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a price that changed because an entry was changed (the size) that the save is pressable on while the new price is being worked out, so that a tap saves the old price for the new size.
  test('where the price changes with an entry: taps while the new price is being checked save nothing, and the new price is the one shown', async ({
    page,
  }) => {
    const { api, watch } = await open(page, NEW_ORDER);
    await fillIn(page, 'Small');
    await expect(page.getByRole('button', { name: 'Save the order at GH₵35.00' })).toBeVisible();

    // The price of a bigger parcel is slow to come (the stand-in is slow on purpose, from now on).
    api.world.previewDelayMs = 900;
    await page.getByRole('radio', { name: 'Large' }).check();
    const checking = page.getByRole('button', { name: 'Checking the price…' });
    await expect(checking).toBeVisible();
    await expect(checking).toBeDisabled();

    await doubleTap(page, checking);
    await expect(page.getByRole('button', { name: 'Save the order at GH₵50.00' })).toBeVisible();
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders`)).toHaveLength(0);
    expect(api.world.orders).toHaveLength(0);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a double tap on a save that is pressable that makes two orders (the second tap is the same press: the command takes one at a time and a retry would be under the same key).
  test('on a save that is ready: two taps make one order', async ({ page }) => {
    const { api, watch } = await open(page, NEW_ORDER);
    await fillIn(page);
    const save = page.getByRole('button', { name: 'Save the order at GH₵40.00' });
    await expect(save).toBeVisible();
    // The price has been read: both taps are presses that are meant.
    await page.waitForTimeout(GUARD_WAIT_MS);

    await doubleTap(page, save);
    await expect(page.getByText(/^Order ACC-OR-2CD3FG is saved\.$/)).toBeVisible();
    expect(api.world.orders).toHaveLength(1);
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders`)).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('a price that appears while the officer taps (Run G1, Part 2, item 10; OB-S1-170a)', () => {
  // Break caught: the second tap of a double tap that straddles the moment a price first appears (the first on the button that says the price is being checked, the second on the save that now says it) saving a price the
  // officer did not read: the answer arrives between the two taps, and the second lands on the save at once.
  test('a tap that lands as the price appears saves nothing, and a tap after the moment saves', async ({
    page,
  }) => {
    const { api, watch } = await open(page, NEW_ORDER, { previewDelayMs: 500 });
    await fillIn(page);
    const checking = page.getByRole('button', { name: 'Checking the price…' });
    await expect(checking).toBeDisabled();
    const save = page.getByRole('button', { name: 'Save the order at GH₵40.00' });
    // The first tap is on the button that is there (it does nothing); the second is on the place the save takes, the moment the price has appeared.
    const box = await checking.boundingBox();
    if (box === null) throw new Error('the button has no place on the screen');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(save).toBeVisible();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(150);
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders`)).toHaveLength(0);
    expect(api.world.orders).toHaveLength(0);

    // The officer read the price and presses: that saves.
    await page.waitForTimeout(GUARD_WAIT_MS);
    await save.click();
    await expect(page.getByText(/^Order ACC-OR-2CD3FG is saved\.$/)).toBeVisible();
    expect(api.world.orders).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('a price that could not be checked, and the checks of a whole order (Run G1, Part 2, item 1)', () => {
  // Break caught: a form left stuck by a check that failed for a reason that is no field's (a lost connection, a fault, a 429): the price column telling the officer to look at fields none of which is marked, the save
  // disabled and nothing offering a new check. Reproduced in Chromium by the review of Run F.
  for (const kind of ['network', 'server'] as const) {
    test(`a ${kind === 'network' ? 'lost connection' : 'fault of the server'} on the first check is told as what it is, keeps the entries, and the officer checks again`, async ({
      page,
    }) => {
      const { api, watch } = await open(page, NEW_ORDER, {
        previewFault: { kind, times: 1, retryAfterSeconds: 0 },
      });
      await fillIn(page);
      await expect(
        page.getByText('The price could not be checked.', { exact: true }),
      ).toBeVisible();
      await expect(page.getByText('Your entries are kept.')).toBeVisible();
      await expect(page.getByText(/The fields marked say what to change/)).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Save the order' })).toBeDisabled();
      await expect(page.getByLabel('Recipient’s name')).toHaveValue('Kofi Asante');
      await page.getByRole('button', { name: 'Check the price again' }).click();
      await expect(page.getByRole('button', { name: 'Save the order at GH₵40.00' })).toBeVisible();
      expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders/preview`)).toHaveLength(2);
      expect(api.unexpected).toEqual([]);
      // The one request that failed is the price check the stand-in was asked to fail (each engine words a lost connection its own way).
      expect(watch.problems.filter((problem) => !problem.includes('/orders/preview'))).toEqual([]);
    });
  }

  // Break caught: a 429 on the first check that leaves the form stuck, or a check that is made again in a loop: after the wait the server asked for there is one new check, by itself, and no more.
  test('a 429 on the first check is checked again once, by itself, when the wait is over', async ({
    page,
  }) => {
    const { api, watch } = await open(page, NEW_ORDER, {
      previewFault: { kind: 'rate-limit', times: 1, retryAfterSeconds: 2 },
    });
    await fillIn(page);
    await expect(page.getByRole('button', { name: 'Save the order at GH₵40.00' })).toBeVisible({
      timeout: 10_000,
    });
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders/preview`)).toHaveLength(2);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems.filter((problem) => !problem.includes('429'))).toEqual([]);
  });

  // Break caught (Run G1, Part 3): a form that asks for the price at every key of a whole order, so that the hub's server is asked a dozen times for one parcel and a slow answer to an early one is drawn late. Typed
  // as a person types, a whole order is checked once, a moment after the last thing the officer chose.
  test('typing a whole order asks for the price once', async ({ page }) => {
    const { api, watch } = await open(page, NEW_ORDER);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Make an order for parcel 1' }),
    ).toBeVisible();
    await page.getByLabel('Recipient’s name').pressSequentially('Kofi Asante', { delay: 20 });
    await page.getByLabel('Recipient’s phone').pressSequentially('024 765 4321', { delay: 20 });
    await page
      .getByLabel('Delivery address')
      .pressSequentially('7 Spintex Road, near the mall', { delay: 20 });
    await page.getByRole('radio', { name: 'Medium' }).check();
    await expect(page.getByRole('button', { name: 'Save the order at GH₵40.00' })).toBeVisible();
    await page.waitForTimeout(900);
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders/preview`)).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('a parcel the officer is waiting on the vendor’s details for (Run G1, Part 2, item 4; D-S7-12)', () => {
  const FIRST_PARCEL = `${NEW_ORDER}?parcel=${parcelIdOf(1)}`;

  // Break caught: a parcel an officer cannot order yet that has no way to be marked, so that the next officer meets the same parcel; a mark that is not on the server; the next order that reopens the parcel just
  // marked; a mark that cannot be taken off; a note that holds a number let through.
  test('the officer marks a parcel with a note, goes on to the next one, sees it under its tab, and takes the mark off', async ({
    page,
  }) => {
    const { api, watch } = await open(page, FIRST_PARCEL);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Make an order for parcel 1' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Waiting for the vendor’s details' }).click();
    const dialog = page.getByRole('alertdialog');
    // A number does not go into the note: the API says so on the note, and the dialog keeps what was typed.
    await dialog.getByLabel('What you asked, and how').fill('rang 0244123456');
    await dialog.getByRole('button', { name: 'Mark the parcel' }).click();
    await expect(
      dialog.getByText('Leave the number out of the note.', { exact: true }),
    ).toBeVisible();
    await expect(dialog.getByLabel('What you asked, and how')).toHaveValue('rang 0244123456');
    await dialog
      .getByLabel('What you asked, and how')
      .fill('Called the vendor, waiting on WhatsApp');
    await dialog.getByRole('button', { name: 'Mark the parcel' }).click();

    // On to the next parcel, which is parcel 2 and not the one just marked.
    await expect(
      page.getByRole('heading', { level: 1, name: 'Make an order for parcel 2' }),
    ).toBeVisible();
    expect(api.world.waiting.get(1)?.note).toBe('Called the vendor, waiting on WhatsApp');
    const marks = made(api, 'PUT', `/intake-parcels/${parcelIdOf(1)}/waiting-for-vendor`);
    expect(marks.at(-1)?.ifMatch).toBe('"v1"');
    expect(marks.at(-1)?.idempotencyKey).toBeUndefined();

    // The page is left when the picture beside the form has been drawn: leaving it with the load in flight is an engine's cancelled request (WebKit words it as a failed one), which the test caused and the page did not. The
    // network being idle is not enough on the development server: it can be so before the picture has been asked for at all (seen on WebKit, with the hook of the start of the run as well as the one of the end).
    await expect(page.getByRole('img', { name: 'Photo of the parcel: Parcel 2' })).toHaveJSProperty(
      'complete',
      true,
    );
    await page.waitForLoadState('networkidle');
    // The vendor's orders page has a tab for the parcels that wait, with the server's count and the note.
    await page.goto(ORDERS);
    await page.getByRole('tab', { name: /Waiting for the vendor’s details/ }).click();
    const rows = page.getByRole('table', { name: 'Parcels and orders' });
    await expect(rows.getByText('Parcel 1', { exact: true })).toBeVisible();
    await expect(rows.getByText('Called the vendor, waiting on WhatsApp')).toBeVisible();
    // The unfiltered list already shows the same note, so the row says nothing of which list it came from: the tab's view is asked for, and the test waits for the request and does not assume it is made by now
    // (a slower runner than a developer's machine found that).
    await expect
      .poll(() =>
        made(api, 'GET', `/hub-intakes/${VENDOR}/orders`).some((call) =>
          call.search.includes('view=waiting_for_vendor'),
        ),
      )
      .toBe(true);

    // The row's picture is drawn before the page is left, for the reason above.
    await expect(rows.locator('img')).toHaveJSProperty('complete', true);
    await page.waitForLoadState('networkidle');
    // The parcel's own form says it is waited on, and one press takes the mark off.
    await page.goto(FIRST_PARCEL);
    await expect(
      page.getByText('You are waiting for the vendor’s details for this parcel.'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Take the mark off' }).click();
    await expect(
      page.getByText('You are waiting for the vendor’s details for this parcel.'),
    ).toHaveCount(0);
    expect(api.world.waiting.size).toBe(0);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems.filter((problem) => !problem.includes('400'))).toEqual([]);
  });

  // Break caught: the second mark of a filled and priced form saving the order behind the dialog (the submit of the dialog heard by the form it is drawn in), found by the security review of the commit that built it.
  test('marking a parcel on a filled and priced form saves no order', async ({ page }) => {
    const { api, watch } = await open(page, FIRST_PARCEL);
    await fillIn(page);
    await expect(page.getByRole('button', { name: 'Save the order at GH₵40.00' })).toBeVisible();
    await page.getByRole('button', { name: 'Waiting for the vendor’s details' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByLabel('What you asked, and how').fill('Called the vendor');
    await dialog.getByLabel('What you asked, and how').press('Enter');
    await expect
      .poll(() => made(api, 'PUT', `/intake-parcels/${parcelIdOf(1)}/waiting-for-vendor`).length)
      .toBe(1);
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders`)).toHaveLength(0);
    expect(api.world.orders).toHaveLength(0);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('an address no zone matches (Run G1, Part 2, item 5; D-S7-5)', () => {
  // Break caught: an address no zone matches that leaves the officer to reword it; the zones of the hub not offered; a choice that does not take the focus; the zone sent without its reason or not at all.
  test('the form offers the hub’s zones, takes the focus to the choice, and prices and saves with the zone and the reason', async ({
    page,
  }) => {
    const { api, watch } = await open(page, NEW_ORDER);
    await page.getByLabel('Recipient’s name').fill('Kofi Asante');
    await page.getByLabel('Recipient’s phone').fill('024 765 4321');
    await page.getByLabel('Delivery address').fill('Nowhere Lane, Kumasi');
    await page.getByRole('radio', { name: 'Medium' }).check();
    const group = page.getByRole('group', { name: /Which zone is it\?/ });
    await expect(group).toBeVisible();
    await expect(group.getByRole('radio')).toHaveCount(7);
    await expect(group.getByRole('radio').first()).toBeFocused();
    await group.getByRole('radio', { name: 'Madina/Adenta' }).check();
    await page.getByLabel(/Why this zone/).fill('The sender said it is in Adenta');
    await expect(page.getByRole('button', { name: 'Save the order at GH₵40.00' })).toBeVisible();
    await pressSave(page, 'Save the order at GH₵40.00');
    await expect(page.getByText(/^Order ACC-OR-2CD3FG is saved\.$/)).toBeVisible();
    const chosen = {
      zone_id: '5eed0101-0000-4000-8000-000000000004',
      note: 'The sender said it is in Adenta',
    };
    expect(
      (
        made(api, 'POST', `/hub-intakes/${VENDOR}/orders/preview`).at(-1)?.body as Record<
          string,
          unknown
        >
      ).destination_zone_authorization,
    ).toEqual(chosen);
    expect(
      (made(api, 'POST', `/hub-intakes/${VENDOR}/orders`)[0]?.body as Record<string, unknown>)
        .destination_zone_authorization,
    ).toEqual(chosen);
    expect(made(api, 'GET', `/hub-intakes/${VENDOR}/destination-zones`)).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems.filter((problem) => !problem.includes('422'))).toEqual([]);
  });
});

test.describe('the parcel’s photo on the order’s page (Run G1, Part 2, item 6; D-S7-14)', () => {
  // Break caught: an order that shows nothing of the parcel it was made for, a photo that cannot be opened whole, or one that opens with no way back to the order.
  test('a tile that opens the photo whole, and gives the officer back the order', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/orders/${FIRST.id}`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
    });
    const tile = page.getByRole('button', { name: 'Photo of the parcel' });
    await expect(tile).toBeVisible();
    await tile.click();
    const viewer = page.getByRole('dialog', { name: 'Photo of the parcel' });
    await expect(viewer).toBeVisible();
    await expect(viewer.getByRole('img', { name: 'Photo of the parcel' })).toBeVisible();
    await expect.poll(() => api.images.length).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(tile).toBeFocused();
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a press on the tile that lands as the picture arrives opens nothing. The placeholder the press began on is replaced by the picture before the press ends, and a browser makes a click only when the element a press began
  // on is still there when it ends (a hosted run on Firefox, 4 December 2026, lost the press in three of the six runs of the screen, at the narrower widths, where the page scrolls to the tile). The link is held until the mouse is down, so that the press is always
  // the one that meets the replacement, whatever the speed of the machine.
  test('a press that is on the tile while its picture arrives still opens the photo whole', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const watch = watchPage(page);
    const api = await stubOrdersApi(page, world(firstMade()));
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Registered after the stand-in's, so that it is asked first: the link goes on to the stand-in once the mouse is down.
    await page.route('**/retrieval-authorization', async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto(`/orders/${FIRST.id}`);
    const tile = page.getByRole('button', { name: 'Photo of the parcel' });
    await expect(tile).toBeVisible();
    await tile.scrollIntoViewIfNeeded();
    const box = await tile.boundingBox();
    if (box === null) throw new Error('The tile has no box.');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    release();
    // The picture arrives while the button is held down.
    await expect(tile.locator('img')).toBeAttached();
    await page.mouse.up();
    await expect(page.getByRole('dialog', { name: 'Photo of the parcel' })).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

/**
 * Waits until the links of photos have stopped being asked for (none in flight, and the same number at two looks a few hundred milliseconds apart: a page of photos is drawn in several turns of a queue of four, each a
 * round trip), and says how many were asked for.
 */
async function linksSettled(api: OrdersApi): Promise<number> {
  let before = -1;
  await expect
    .poll(
      () => {
        const now = api.links.asked.length;
        const steady = now === before && api.links.current === 0;
        before = now;
        return steady;
      },
      { intervals: [400], timeout: 20_000 },
    )
    .toBe(true);
  return api.links.asked.length;
}

/**
 * Waits until the page has drawn its photo, so that the test can leave it (a reload, a visit to another page) with no load in flight. An engine that is told to leave a page cancels a load that has not finished,
 * and WebKit and Firefox tell a cancelled request as a failed one, which the test caused and the page did not: the hosted run of main of 6 December 2026, on WebKit, failed the test of two parcels checked in and one
 * missing on the photo of the third order, cancelled by the reload that follows the write-off (`token=issued-5`). With the photo held back 800 ms the same test fails on WebKit with the photo cancelled at each of its three
 * leaves. A photo is drawn only when its link has come, so the picture is waited for to be in the page first and then to be drawn, and the network to be idle. The pages this is for have one photo each: a page with none
 * would wait here in vain, which is the test's to be told.
 */
async function picturesDrawn(page: Page): Promise<void> {
  const pictures = page.locator('img[src*="/test-evidence-store/"]');
  await expect(pictures).not.toHaveCount(0);
  await expect
    .poll(() =>
      pictures.evaluateAll((images) =>
        images.every(
          (image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
        ),
      ),
    )
    .toBe(true);
  await page.waitForLoadState('networkidle');
}

test.describe('the photos of the order screens are asked for through the portal’s one queue (Run G2, Part 2, item 4; OB-S1-169 item 20)', () => {
  // Break caught: the close page that asks for the link of each of its hundred tiles the moment it opens (a hundred requests of the session in a second), or for more than four at once, or for a photo twice.
  test('the close page asks for the links of its tiles as they come near the screen, four at a time at most, and for none twice', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    const { api, watch } = await open(page, `/intakes/${VENDOR}/close`, {
      vendorState: 'ITEMIZING',
      parcelCount: 130,
      linkDelayMs: 120,
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Close Kente Crafts' })).toBeVisible();
    // The hundred parcels the closure names are drawn, and the thirty after them are told of in a line.
    await expect(page.getByText(/^Parcel \d+$/)).toHaveCount(100);
    await expect(page.getByText(/Showing 100 of 130 parcels\./)).toBeVisible();

    // When the page opens only the tiles near the screen are asked for: the last of the hundred is a long way below it.
    const opened = await linksSettled(api);
    expect(opened).toBeGreaterThan(0);
    expect(opened).toBeLessThan(100);
    expect(api.links.asked).not.toContain(photoIdOf(100));

    // Going down the page, a tile that comes near is asked for as it does, and the last one is asked for when the page gets to it.
    for (let place = 10; place <= 100; place += 10) {
      await page.getByText(`Parcel ${String(place)}`, { exact: true }).scrollIntoViewIfNeeded();
    }
    const down = await linksSettled(api);
    expect(down).toBeGreaterThan(opened);
    expect(down).toBeLessThanOrEqual(100);
    expect(api.links.asked).toContain(photoIdOf(100));

    // Each photo was asked for once, only the photos of the hundred the page draws were asked for (never one of the thirty it does not), and never more than four were being asked for at once.
    expect(new Set(api.links.asked).size).toBe(api.links.asked.length);
    const drawn = new Set(Array.from({ length: 100 }, (_, index) => photoIdOf(index + 1)));
    expect(api.links.asked.filter((photo) => !drawn.has(photo))).toEqual([]);
    expect(api.links.peak).toBeLessThanOrEqual(4);
    // The delay made the requests overlap, so the bound of four was in play and was not met by luck.
    expect(api.links.peak).toBeGreaterThan(1);

    // Going back up asks for nothing: a picture that is drawn keeps its link.
    await page
      .getByRole('heading', { level: 1, name: 'Close Kente Crafts' })
      .scrollIntoViewIfNeeded();
    await page.getByText('Parcel 1', { exact: true }).scrollIntoViewIfNeeded();
    expect(await linksSettled(api)).toBe(down);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a refusal for being too fast (429, with the wait the API asks for) that stops only what is asked for after it: the tiles already waiting in the queue are sent one after another into the limit that has
  // just been told, and every tile after the first says "not available".
  test('a refusal for being too fast holds the links not yet asked for, which go on when the wait is over, and refuses no other photo', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    const { api, watch } = await open(page, `/intakes/${VENDOR}/close`, {
      vendorState: 'ITEMIZING',
      parcelCount: 130,
      linkDelayMs: 100,
      linkFault: { times: 1, retryAfterSeconds: 2 },
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Close Kente Crafts' })).toBeVisible();
    await expect.poll(() => api.links.refusedAt !== undefined).toBe(true);
    const refusedAt = api.links.refusedAt ?? 0;

    // The wait the API asked for (two seconds) is kept: the next link is asked for after it, not in it.
    await expect
      .poll(() => api.links.at.some((moment) => moment > refusedAt), { timeout: 15_000 })
      .toBe(true);
    const next = Math.min(...api.links.at.filter((moment) => moment > refusedAt));
    expect(next - refusedAt).toBeGreaterThanOrEqual(1800);

    // And then the page goes on: the tiles near the screen are asked for and drawn, and the one that was refused is the one that says so.
    await linksSettled(api);
    expect(api.links.asked.length).toBeGreaterThan(5);
    await expect(page.getByText('Photo not available')).toHaveCount(1);
    expect(api.links.peak).toBeLessThanOrEqual(4);
    expect(new Set(api.links.asked).size).toBe(api.links.asked.length);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems.filter((problem) => !problem.includes('429'))).toEqual([]);
  });

  // Break caught: a vendor's orders that draw the photo of each of its twenty-five rows at once, ask for a photo twice when the officer goes on to the next page, or ask for a page's photos that is no longer drawn.
  test('a vendor’s orders ask for the links of the tiles of the page they are on, and the next page for its own', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    const { api, watch } = await open(page, ORDERS, { parcelCount: 130, linkDelayMs: 80 });
    const rows = page.getByRole('table', { name: 'Parcels and orders' });
    await expect(rows.getByText('Parcel 1', { exact: true })).toBeVisible();
    // At this height the table begins below the first screen, so only the rows near it are asked for when the page opens: the last row of the page is a long way down.
    const first = await linksSettled(api);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(25);
    expect(api.links.asked).not.toContain(photoIdOf(25));

    // Going down the page asks for the others as they come near: only this page's parcels, and each once.
    for (let place = 5; place <= 25; place += 5) {
      await rows.getByText(`Parcel ${String(place)}`, { exact: true }).scrollIntoViewIfNeeded();
    }
    const down = await linksSettled(api);
    expect(down).toBeGreaterThan(first);
    expect(down).toBeLessThanOrEqual(25);
    expect(api.links.asked).toContain(photoIdOf(25));
    const page1 = new Set(Array.from({ length: 25 }, (_, index) => photoIdOf(index + 1)));
    expect(api.links.asked.filter((photo) => !page1.has(photo))).toEqual([]);
    expect(new Set(api.links.asked).size).toBe(down);

    // The next page asks for its own tiles and none of the first page's.
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(rows.getByText('Parcel 26', { exact: true })).toBeVisible();
    await linksSettled(api);
    const page2 = new Set(Array.from({ length: 25 }, (_, index) => photoIdOf(index + 26)));
    const later = api.links.asked.slice(down);
    expect(later.length).toBeGreaterThan(0);
    expect(later.filter((photo) => !page2.has(photo))).toEqual([]);
    expect(api.links.peak).toBeLessThanOrEqual(4);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: the tile of an order's page and the viewer it opens each asking for a link of their own (two requests of the session for the one photo), or a link asked for again each time the photo is opened.
  test('the tile of the order’s page and the viewer it opens draw from one link, however often the photo is opened', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/orders/${FIRST.id}`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
    });
    const tile = page.getByRole('button', { name: 'Photo of the parcel' });
    await expect(tile).toBeVisible();
    expect(await linksSettled(api)).toBe(1);
    expect(api.links.asked).toEqual([photoIdOf(1)]);
    for (let time = 0; time < 2; time += 1) {
      await tile.click();
      const viewer = page.getByRole('dialog', { name: 'Photo of the parcel' });
      await expect(viewer.getByRole('img', { name: 'Photo of the parcel' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(viewer).toHaveCount(0);
    }
    expect(await linksSettled(api)).toBe(1);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: the photo beside the order form asked for again when the price appears and the form is drawn again, or asked for by a form that has no parcel.
  test('the photo beside the order form is asked for once, whatever the form does around it', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `${NEW_ORDER}?parcel=${parcelIdOf(1)}`);
    await expect.poll(() => api.images.length).toBeGreaterThan(0);
    // What the photo costs when the form opens: one link in the production build; the development server runs an effect twice (strict mode), and a photo that is wanted from the first moment is asked for by each.
    const opened = await linksSettled(api);
    expect(opened).toBeLessThanOrEqual(test.info().project.name.includes('-dev-') ? 2 : 1);
    expect(new Set(api.links.asked)).toEqual(new Set([photoIdOf(1)]));
    // And the form's own work asks for no more: the fields, the price that appears and the form drawn again do not ask for the photo again.
    await fillIn(page);
    await expect(page.getByText('GH₵40.00').first()).toBeVisible();
    expect(await linksSettled(api)).toBe(opened);
    expect(new Set(api.links.asked)).toEqual(new Set([photoIdOf(1)]));
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('the early orders as a loop (Run G2, Part 2, item 1; D-D6, D-S7-4, OB-S1-169 item 9)', () => {
  /** A vendor whose check-in is open and whose three parcels are not here yet: the orders are made from the photos. */
  const NOT_HERE = (): Partial<World> => ({
    vendorState: 'AWAITING_COUNT',
    parcelStates: new Map<number, ParcelState>([
      [1, 'EXPECTED'],
      [2, 'EXPECTED'],
      [3, 'EXPECTED'],
    ]),
  });
  /** The same vendor with its three orders already made from the photos: each waits for its parcel. */
  const THREE_EARLY = (): Partial<World> => ({
    ...NOT_HERE(),
    orders: [1, 2, 3].map((parcel) => storedOrder(parcel, { status: 'EARLY_QUOTE' })),
  });

  // Break caught: the early orders reachable from the receiving page alone, a loop that costs a trip to the list for each parcel, or an order made early drawn as a fixed price.
  test('three orders are made from the photos, one after the other, with no trip back to the list', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/orders-to-make', NOT_HERE());

    // The way in from Orders to make: the vendors whose check-in is open, and the act that starts their orders.
    await page.getByRole('tab', { name: 'Being checked in' }).click();
    await expect(page.getByText('0 of 3 here').first()).toBeVisible();
    await page.getByRole('link', { name: 'Start orders from the photos: Kente Crafts' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Orders for Kente Crafts' }),
    ).toBeVisible();
    // The page opens on the parcels that are not here yet, and says what can be done now.
    await expect(page.getByRole('tab', { name: /Not here yet/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(
      page.getByText(/You can make orders now for the parcels that are not here yet/),
    ).toBeVisible();

    // Three orders, one after the other, each for the next parcel that is not here yet: no trip back to the list.
    await page.getByRole('link', { name: 'Make the next order' }).first().click();
    for (const parcel of [1, 2, 3]) {
      await expect(
        page.getByRole('heading', {
          level: 1,
          name: `Make an order for parcel ${String(parcel)}`,
        }),
      ).toBeVisible();
      await fillIn(page);
      await pressSave(page, /^Save the order at /);
      await expect(page.getByText(/^Order ACC-OR-[A-Z0-9]+ is saved\.$/)).toBeVisible();
      await expect(page.getByText(/The order waits for its parcel\./)).toBeVisible();
      if (parcel < 3) await page.getByRole('link', { name: 'Make the next order' }).click();
    }
    // None is left that is not here yet: the screen says so, and offers neither a next order nor the close.
    await expect(page.getByText(/Every parcel that is not here yet has an order\./)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Make the next order' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Close this vendor' })).toHaveCount(0);
    expect(api.world.orders.map((order) => order.parcel)).toEqual([1, 2, 3]);
    expect(api.world.orders.every((order) => order.status === 'EARLY_QUOTE')).toBe(true);

    // The vendor's page: three orders that wait for their parcels.
    await page.getByRole('link', { name: 'Back to the orders' }).click();
    const rows = page.getByRole('table', { name: 'Parcels and orders' });
    await expect(rows.getByText('Waiting for its parcel')).toHaveCount(3);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a parcel that arrives whose order is not confirmed, a missing parcel's order that says it waits for its parcel, or one that is lost from the list.
  test('two parcels are checked in and one is missing: the orders of the two are confirmed, the third is told as missing, and as not received once it is written off', async ({
    page,
  }) => {
    const first = storedOrder(1);
    const third = storedOrder(3);
    const { api, watch } = await open(page, `/orders/${first.id}`, THREE_EARLY());

    // The first order waits for its parcel, at a price that is calculated and not fixed.
    await expect(page.getByRole('heading', { level: 1, name: first.code })).toBeVisible();
    await expect(page.getByText('Calculated price (not fixed)')).toBeVisible();
    await expect(page.getByText('Waiting for its parcel').first()).toBeVisible();

    // The check-in is made final: two parcels are here and one is missing. The page reads the order again and says what it is now. Each page of this test is left (a reload, a visit) only when its picture has been
    // drawn: leaving a page with the load in flight is an engine's cancelled request (WebKit and Firefox word it as a failed one), which the test caused and the page did not.
    await picturesDrawn(page);
    finishCheckIn(api.world, [1, 2]);
    await page.reload();
    await expect(page.getByText('Confirmed: its price is fixed.')).toBeVisible();
    await expect(page.getByText('Fixed price')).toBeVisible();
    await expect(page.getByText('Waiting for its parcel')).toHaveCount(0);

    // The vendor's page tells where each parcel stands, and that a senior officer decides about the missing one.
    await picturesDrawn(page);
    await page.goto(ORDERS);
    await expect(
      page.getByText(
        /A senior officer is deciding what to do about the missing or damaged parcels\./,
      ),
    ).toBeVisible();
    await expect(page.getByText(/still being checked in/)).toHaveCount(0);
    await page.getByRole('tab', { name: /^All/ }).click();
    const rows = page.getByRole('table', { name: 'Parcels and orders' });
    await expect(rows.getByText('Confirmed — price fixed')).toHaveCount(2);
    await expect(rows.getByText('Missing', { exact: true })).toBeVisible();

    // The page is left when the pictures of the table have been drawn, as the test of the picture beside the form leaves its own: leaving it with a load in flight is an engine's cancelled request, which the test caused and
    // the page did not (hosted runs of 4 December 2026, on WebKit and on Firefox, found two thumbnails cancelled by the next line).
    await linksSettled(api);
    await expect
      .poll(() =>
        rows
          .locator('img')
          .evaluateAll((images) =>
            images.every(
              (image) =>
                image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
            ),
          ),
      )
      .toBe(true);
    await page.waitForLoadState('networkidle');

    // The order of the parcel that is missing is told as one that will not go out unless the parcel is found.
    await page.goto(`/orders/${third.id}`);
    await expect(page.getByRole('heading', { level: 1, name: third.code })).toBeVisible();
    await expect(
      page.getByText('Parcel missing — this order will not go out unless the parcel is found.'),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Change this order' })).toHaveCount(0);

    // A senior officer writes off what is missing: the order stays on record as the order of a parcel that was not received.
    await picturesDrawn(page);
    writeOffMissing(api.world);
    await page.reload();
    await expect(
      page.getByText(
        'Parcel not received — the order stays on record, with no price to pay, and will not go out.',
      ),
    ).toBeVisible();
    await expect(page.getByText('Parcel not received. Nothing to pay.')).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('a refresh that fails while an officer is typing (Run G2, Part 2, item 3; OB-S1-169 item 10)', () => {
  // Break caught: the vendor's read that fails drawn as an error in place of the form, which took the name, the phone, the address and the size with it, or a line that the officer cannot answer.
  test('keeps the page and every entry, says in a line that it could not be refreshed, and mends with Try again', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `${NEW_ORDER}?parcel=${parcelIdOf(1)}`);
    await fillIn(page);
    await expect(page.getByRole('button', { name: /^Save the order at / })).toBeVisible();
    // Another officer made the vendor's first order meanwhile (its version moved), so the save is refused as stale; and the vendor cannot be read for a moment.
    api.world.vendorState = 'ITEMIZING';
    api.world.vendorReadDown = true;
    await pressSave(page, /^Save the order at /);
    await expect(page.getByText(/This vendor changed while you were working/)).toBeVisible();

    // The one press that checks again reads the vendor, and the read fails: the page is kept, with every entry, and says so in a line.
    await page.getByRole('button', { name: 'Check the price again' }).click();
    await expect(page.getByText('This could not be refreshed.')).toBeVisible();
    await expect(page.getByLabel('Recipient’s name')).toHaveValue('Kofi Asante');
    await expect(page.getByLabel('Recipient’s phone')).toHaveValue('024 765 4321');
    await expect(page.getByLabel('Delivery address')).toHaveValue('7 Spintex Road, near the mall');
    await expect(page.getByRole('radio', { name: 'Medium' })).toBeChecked();
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);

    // The vendor can be read again: the line's own Try again reads it, the line goes, nothing typed is lost, and the order is saved from the same form on the version that was read.
    api.world.vendorReadDown = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('This could not be refreshed.')).toHaveCount(0);
    await expect(page.getByLabel('Recipient’s name')).toHaveValue('Kofi Asante');
    await pressSave(page, /^Save the order at /);
    await expect(page.getByText(/^Order ACC-OR-[A-Z0-9]+ is saved\.$/)).toBeVisible();
    const saves = made(api, 'POST', `/hub-intakes/${VENDOR}/orders`).filter((call) =>
      call.path.endsWith('/orders'),
    );
    expect(saves.at(-1)?.ifMatch).toBe('"v2"');
    expect(api.unexpected).toEqual([]);
    expect(
      watch.problems.filter((problem) => !problem.includes('409') && !problem.includes('503')),
    ).toEqual([]);
  });
});

test.describe('the recipient correction, refused (Run G1, Part 2, item 7)', () => {
  // Break caught: a refused phone told as "Check the note marked below" with nothing marked; the phone shown to the officer in the API's international form and not as they write it.
  test('a refused phone is marked on the phone with the focus on it, and the phone is shown as it is written', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/orders/${FIRST.id}`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
    });
    await expect(
      page.getByRole('region', { name: 'What it holds' }).getByText('024 123 4567'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Correct the recipient' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByLabel(/Recipient’s phone/)).toHaveValue('024 123 4567');
    await dialog.getByLabel(/Recipient’s phone/).fill('not a number');
    await dialog.getByLabel(/Why are you correcting this\?/).fill('A typo');
    await dialog.getByRole('button', { name: 'Save the correction' }).click();
    await expect(
      dialog.getByText('That doesn’t look like a phone number. Check the digits.'),
    ).toBeVisible();
    await expect(dialog.getByLabel(/Recipient’s phone/)).toBeFocused();
    await expect(dialog.getByText(/Check the note marked below/)).toHaveCount(0);
    expect(made(api, 'POST', `/orders/${FIRST.id}/recipient-correction`)).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems.filter((problem) => !problem.includes('400'))).toEqual([]);
  });
});

test.describe('a refusal that removes the save (Run G1, Part 2, item 8)', () => {
  // Break caught: a refusal that removes the save told in an alert at the top of a form that is two screens tall at 768 px, with the focus lost with the button: it is told beside the save, in view, with the focus.
  test('is told beside the save, in view, with the focus on it, at 768 px', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    const { api, watch } = await open(page, `${NEW_ORDER}?parcel=${parcelIdOf(1)}`, {
      takenAtSave: 1,
    });
    await fillIn(page);
    await pressSave(page, 'Save the order at GH₵40.00');
    const beside = page.locator('[data-refusal]');
    await expect(beside).toBeVisible();
    await expect(
      beside.getByText('This parcel already has an order. Open the orders to see it.'),
    ).toBeVisible();
    await expect(beside).toBeFocused();
    await expect(beside).toBeInViewport();
    await expect(page.getByRole('alert')).toHaveCount(1);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems.filter((problem) => !problem.includes('409'))).toEqual([]);
  });
});

test.describe('a vendor counted without photos is named by its vendor (Run G1, Part 2, item 9)', () => {
  // Break caught: a vendor counted without photos called by its code alone in the queue and on its page, and its run read just to find its name.
  test('the queue and the vendor’s page name it, with no read of its run', async ({ page }) => {
    const { api, watch } = await open(page, '/orders-to-make', {
      mode: 'BLIND_COUNT',
      vendorState: 'ITEMIZING',
    });
    await page.getByRole('tab', { name: 'Being worked' }).click();
    const row = page.getByRole('table', { name: 'Vendors with orders to make' });
    await expect(row.getByText(/ACC-IN-[A-Z0-9]+ · Counted without photos/)).toBeVisible();
    await row.getByRole('link', { name: 'Fixture Sender' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Orders for Fixture Sender' }),
    ).toBeVisible();
    expect(made(api, 'GET', `/receiving-runs/${MANIFEST_ID}`)).toHaveLength(0);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('a double tap on the change of an order (D-S7-2)', () => {
  const early = () => storedOrder(2, { status: 'EARLY_QUOTE', size: 'SMALL', price: 3500 });

  // Break caught: the change saved on a price that is not the price of what is on the screen, by taps while the new price is being worked out.
  test('taps while the price of the change is being checked save nothing', async ({ page }) => {
    const order = early();
    const { api, watch } = await open(page, `/orders/${order.id}/amend`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1), order],
      previewDelayMs: 900,
    });
    await page.getByRole('radio', { name: 'Large' }).check();
    await page
      .getByLabel(/Why are you changing this order\?/)
      .fill('The parcel is bigger than its photo showed');
    const checking = page.getByRole('button', { name: 'Checking the price…' });
    await expect(checking).toBeVisible();
    await expect(checking).toBeDisabled();

    await doubleTap(page, checking);
    await expect(page.getByRole('button', { name: 'Save the change at GH₵50.00' })).toBeVisible();
    expect(made(api, 'PATCH', `/orders/${order.id}`)).toHaveLength(0);
    expect(api.world.orders[1]?.size).toBe('SMALL');
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('what the stand-in keeps that the API keeps (Run F, Part 3)', () => {
  // Break caught: a stand-in that lets the officer who asked for a change decide it, so that the answer of the screen to the API's refusal (SELF_APPROVAL_FORBIDDEN) was never seen in a browser.
  test('the officer who asked for a change of who pays is told that a different officer decides it', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/orders/${FIRST.id}`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
      permissions: [
        'hub.read',
        'pricing.read',
        'pricing.correction.create',
        'pricing.correction.approve',
      ],
    });
    await page.getByRole('button', { name: 'Change who pays' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('radio', { name: 'The sender pays all of it' }).check();
    await dialog.getByLabel(/Why should it change\?/).fill('The vendor will pay on the phone');
    await dialog.getByRole('button', { name: 'Ask for the change' }).click();
    await page.getByRole('link', { name: 'Open the correction' }).click();

    // The same officer holds the key to decide, and the server's rule is that nobody decides what they asked.
    await page.getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Yes, approve' }).click();
    await expect(
      page
        .getByRole('alertdialog')
        .getByText('A different officer decides a change you asked for.'),
    ).toBeVisible();
    expect(api.world.corrections[0]?.state).toBe('REQUESTED');
    expect(api.unexpected).toEqual([]);
    // The refusal is the one answer of its kind this test expects (the browser logs a refused request as a failed resource).
    expect(watch.problems.filter((problem) => !problem.includes('422'))).toEqual([]);
  });

  // Break caught: a stand-in that prices a parcel that already has an order, so that the answer of the screen to that refusal (parcel_ordered) was never seen in a browser.
  test('a parcel that already has an order says so with its code and a link, draws no form, and asks for no price', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `${NEW_ORDER}?parcel=${parcelIdOf(1)}`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
    });
    await expect(page.getByText('Parcel 1 already has its order, ACC-OR-2CD3FG.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open the order' })).toHaveAttribute(
      'href',
      `/orders/${FIRST.id}`,
    );
    await expect(page.getByLabel('Recipient’s name')).toHaveCount(0);
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders/preview`)).toHaveLength(0);
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/orders`)).toHaveLength(0);
    expect(api.world.orders).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a digest that covers the size and the price alone, which accepts a save whose terms (who pays, the declared value) are not the ones that were priced; and a key seen with another body that makes a second
  // order or is answered as the first save.
  test('the digest of a price covers every term it was worked out from, and a key seen with another body is refused', async ({
    page,
  }) => {
    const { api } = await open(page, NEW_ORDER);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Make an order for parcel 1' }),
    ).toBeVisible();
    // Requests sent as the page sends them (the stand-in answers every request of the browser to the API), with the bodies of a person: not through the screen, which would never send a stale digest.
    const result = await page.evaluate(
      async ({ vendor, parcel }) => {
        const headers = { 'content-type': 'application/json' };
        const base = {
          parcel_id: parcel,
          recipient: {
            name: 'Kofi Asante',
            phone: '024 765 4321',
            location: { address: '7 Spintex Road' },
          },
          size_class: 'MEDIUM',
          lane: 'DOORSTEP',
          is_high_value: false,
          is_serialized_goods: false,
        };
        const post = async (path: string, body: unknown, extra: Record<string, string> = {}) => {
          const response = await fetch(`/api/v1/hub-intakes/${vendor}${path}`, {
            method: 'POST',
            headers: { ...headers, ...extra },
            body: JSON.stringify(body),
          });
          return {
            status: response.status,
            body: (await response.json()) as Record<string, unknown>,
          };
        };
        const priced = await post('/orders/preview', base);
        const token = priced.body.terms_token as string;
        // Who pays is another term: the digest of the first price is not the digest of this one.
        const key = crypto.randomUUID();
        const changed = await post(
          '/orders',
          { ...base, payer_override: { payer_intent: 'RECIPIENT_PAYS' }, reviewed_terms: token },
          { 'Idempotency-Key': key, 'If-Match': '"v1"' },
        );
        // The same save, as priced, is made once; the same key with the same body answers the first; with another body it is refused.
        const made = await post(
          '/orders',
          { ...base, reviewed_terms: token },
          { 'Idempotency-Key': key, 'If-Match': '"v1"' },
        );
        const replay = await post(
          '/orders',
          { ...base, reviewed_terms: token },
          { 'Idempotency-Key': key, 'If-Match': '"v1"' },
        );
        const other = await post(
          '/orders',
          { ...base, size_class: 'SMALL', reviewed_terms: token },
          { 'Idempotency-Key': key, 'If-Match': '"v1"' },
        );
        return { changed, made, replay, other };
      },
      { vendor: VENDOR, parcel: parcelIdOf(1) },
    );
    expect(result.changed.status).toBe(409);
    expect((result.changed.body.details as { rule: string }).rule).toBe('terms_changed');
    expect(result.made.status).toBe(201);
    expect(result.replay.status).toBe(201);
    expect(result.replay.body).toEqual(result.made.body);
    expect(result.other.status).toBe(409);
    expect(result.other.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    // One order was made, whatever was asked of the key afterwards.
    expect(api.world.orders).toHaveLength(1);
  });

  // Break caught: a long vendor read as one list, the count of a page told for the count of the vendor, or a next page that is not asked for with the token the first gave.
  test('a vendor of 130 parcels is worked a page at a time, and its counts are the vendor’s', async ({
    page,
  }) => {
    const { api, watch } = await open(page, ORDERS, { parcelCount: 130 });
    await expect(
      page.getByRole('heading', { level: 1, name: 'Orders for Kente Crafts' }),
    ).toBeVisible();
    // The counts are the vendor's: 130 parcels need an order, which no page holds.
    await expect(
      page.getByText('Need an order', { exact: true }).locator('xpath=following-sibling::*[1]'),
    ).toHaveText('130');
    const rows = page.getByRole('table', { name: 'Parcels and orders' });
    await expect(rows.getByText('Parcel 1', { exact: true })).toBeVisible();
    const first = made(api, 'GET', `/hub-intakes/${VENDOR}/orders`).at(-1);
    // The API's own page is twenty-five when the page does not say.
    const size = Number(new URLSearchParams(first?.search).get('page_size') ?? '25');
    expect(size).toBeLessThan(130);
    await expect(rows.getByText(`Parcel ${String(size)}`, { exact: true })).toBeVisible();
    await expect(rows.getByText(`Parcel ${String(size + 1)}`, { exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(rows.getByText(`Parcel ${String(size + 1)}`, { exact: true })).toBeVisible();
    await expect(rows.getByText('Parcel 1', { exact: true })).toHaveCount(0);
    // The second page was asked for with the token the first one gave, and never as one list.
    const second = made(api, 'GET', `/hub-intakes/${VENDOR}/orders`).at(-1);
    expect(new URLSearchParams(second?.search).get('page_token')).toBe(String(size));
    // And so on to the last page, which holds what is left of the hundred and thirty.
    for (let page_ = 2; page_ * size < 130; page_ += 1) {
      await page.getByRole('button', { name: 'Next page' }).click();
    }
    await expect(rows.getByText('Parcel 130', { exact: true })).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('correcting the recipient of a confirmed order (D-S7-1, Run F)', () => {
  // Break caught: a correction with no reason, the whole recipient sent for one field, the version not sent, an order not read again, or a history that does not say a correction was made and why.
  test('an officer corrects a phone with a reason, on the version read, and the history keeps it', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/orders/${FIRST.id}`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
    });
    await page.getByRole('button', { name: 'Correct the recipient' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'Save the correction' }).click();
    await expect(dialog.getByText('Write why you are correcting this.')).toBeVisible();
    await dialog.getByLabel(/Recipient’s phone/).fill('024 765 4321');
    await dialog.getByLabel(/Why are you correcting this\?/).fill('The phone had a digit wrong');
    await dialog.getByRole('button', { name: 'Save the correction' }).click();

    await expect(
      page.getByText(`The recipient of order ${FIRST.code} was corrected.`),
    ).toBeVisible();
    const request = made(api, 'POST', `/orders/${FIRST.id}/recipient-correction`)[0];
    expect(request?.ifMatch).toBe('"o1"');
    expect(request?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(request?.body).toEqual({
      note: 'The phone had a digit wrong',
      recipient: { phone: '024 765 4321' },
    });
    // The order is read again as it stands: the new phone is what it holds, and the history keeps the correction with its reason.
    await expect(
      page.getByRole('region', { name: 'What it holds' }).getByText('024 765 4321'),
    ).toBeVisible();
    // The history says what was corrected in words (Run G2, Part 1, item 3), and not "Changed: the recipient."
    await expect(page.getByText('Corrected the recipient: the phone number.')).toBeVisible();
    await expect(page.getByText('Changed: the recipient.')).toHaveCount(0);
    await expect(page.getByText(/Reason: The phone had a digit wrong/)).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (Run G2, Part 1, item 3): a history that words every correction alike, so that nobody reading it can tell a digit of a phone put right from an address that was moved; or one that draws what the
  // name or the address were and became (the history says which part, never the value).
  test('the history says which parts of the recipient each correction corrected, and draws none of their values', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/orders/${FIRST.id}`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
    });
    // The name and the address (the same zone) are corrected together.
    await page.getByRole('button', { name: 'Correct the recipient' }).click();
    let dialog = page.getByRole('alertdialog');
    await dialog.getByLabel(/Recipient’s name/).fill('Kofi Asante');
    await dialog.getByLabel(/Delivery address/).fill('7 Spintex Road, near the mall');
    await dialog.getByLabel(/Why are you correcting this\?/).fill('It was for another person');
    await dialog.getByRole('button', { name: 'Save the correction' }).click();
    await expect(
      page.getByText('Corrected the recipient: the address and the name.'),
    ).toBeVisible();

    // The phone alone, on the version that correction left.
    await page.getByRole('button', { name: 'Correct the recipient' }).click();
    dialog = page.getByRole('alertdialog');
    await dialog.getByLabel(/Recipient’s phone/).fill('024 765 4321');
    await dialog.getByLabel(/Why are you correcting this\?/).fill('The phone had a digit wrong');
    await dialog.getByRole('button', { name: 'Save the correction' }).click();
    await expect(page.getByText('Corrected the recipient: the phone number.')).toBeVisible();

    // Both records are in the history, each with its reason, and no record says "Changed".
    await expect(page.getByText(/Reason: It was for another person/)).toBeVisible();
    await expect(page.getByText(/Reason: The phone had a digit wrong/)).toBeVisible();
    await expect(page.getByText(/^Changed:/)).toHaveCount(0);
    // What the recipient was is not in the history: the old name and the old address appear nowhere on the page, and the new ones only where the order says what it holds.
    await expect(page.getByText('Ama Mensah')).toHaveCount(0);
    await expect(page.getByText('12 Madina Estate, near the market')).toHaveCount(0);
    const holds = page.getByRole('region', { name: 'What it holds' });
    await expect(holds.getByText('Kofi Asante')).toBeVisible();
    await expect(page.getByText('Kofi Asante')).toHaveCount(1);
    await expect(page.getByText('7 Spintex Road, near the mall')).toHaveCount(1);
    expect(made(api, 'POST', `/orders/${FIRST.id}/recipient-correction`)).toHaveLength(2);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: an address in another zone corrected as if nothing moved (the price would), or refused as "something went wrong" with the dialog lost.
  test('an address in another zone is refused in words, and nothing changes', async ({ page }) => {
    const { api, watch } = await open(page, `/orders/${FIRST.id}`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
    });
    await page.getByRole('button', { name: 'Correct the recipient' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByLabel(/Delivery address/).fill('Community 1, Tema');
    await dialog.getByLabel(/Why are you correcting this\?/).fill('Wrong town');
    await dialog.getByRole('button', { name: 'Save the correction' }).click();
    await expect(
      dialog.getByText(
        /That address is in another zone, so it moves where the order goes or what it costs\. It cannot be corrected here: use Send to another address/,
      ),
    ).toBeVisible();
    expect(api.world.orders[0]?.address).toBe('12 Madina Estate, near the market');
    expect(api.unexpected).toEqual([]);
    expect(watch.problems.filter((problem) => !problem.includes('409'))).toEqual([]);
  });
});

test.describe('closing a vendor and its summary', () => {
  // Three orders made, the vendor being worked: each test has orders of its own, which the stand-in changes.
  const ALL_MADE = (): Partial<World> => ({
    vendorState: 'ITEMIZING',
    orders: [
      storedOrder(1),
      storedOrder(2, { size: 'MEDIUM', price: 4000 }),
      storedOrder(3, { size: 'LARGE', price: 5000 }),
    ],
  });

  // Break caught: a close that is not on the assessment the officer read, one made with no confirmation, a vendor said to be paid when it is only closed, or no way on to the summary.
  test('the facts are shown apart, the close is confirmed, and the summary lists the orders with their prices', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/intakes/${VENDOR}/close`, ALL_MADE());
    await expect(page.getByRole('heading', { level: 1, name: 'Close Kente Crafts' })).toBeVisible();
    await expect(
      page.getByText('Every parcel received has an order. You can close this vendor.'),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Close this vendor' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByText('Close this vendor?')).toBeVisible();
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/close`)).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Yes, close it' }).click();

    await expect(page.getByText('The vendor is closed.')).toBeVisible();
    const close = made(api, 'POST', `/hub-intakes/${VENDOR}/close`)[0];
    expect(close?.ifMatch).toBe('"v2"');
    expect(close?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(close?.body).toEqual({ reviewed_assessment: expect.stringMatching(/^[0-9a-f]{64}$/) });

    await page.getByRole('link', { name: 'See the summary' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Summary for Kente Crafts' }),
    ).toBeVisible();
    const table = page.getByRole('table', { name: 'Order' });
    await expect(table.getByText('GH₵35.00')).toBeVisible();
    await expect(table.getByText('GH₵40.00')).toBeVisible();
    await expect(table.getByText('GH₵50.00')).toBeVisible();
    await expect(page.getByText('What was said about this')).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  test('a vendor with parcels still to order is told so, and is not closed by an officer who has no exception to give', async ({
    page,
  }) => {
    const { api } = await open(page, `/intakes/${VENDOR}/close`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Close Kente Crafts' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close this vendor' })).toHaveCount(0);
    // D-S7-11: parcels still to order are the officer's, who calls or messages the vendor: the page says what is theirs to do, and does not point to a list this vendor is never in.
    await expect(
      page.getByText(/Make their orders: call or message the vendor for what is missing\./),
    ).toBeVisible();
    await expect(page.getByText(/Needs a senior/)).toHaveCount(0);
    await expect(page.getByRole('link', { name: /list for a senior officer/ })).toHaveCount(0);
    expect(made(api, 'POST', `/hub-intakes/${VENDOR}/close`)).toHaveLength(0);
  });
});

test.describe('an order, and who pays for it', () => {
  // Break caught: a change of an order whose price is fixed (it is a request), a price of the page's own in the proposal, or a request that does not say who decides it.
  test('an officer asks to change who pays, and a senior officer decides it on the page of the change', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/orders/${FIRST.id}`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
      permissions: ['hub.read', 'pricing.read', 'pricing.correction.create'],
    });
    await expect(page.getByRole('heading', { level: 1, name: FIRST.code })).toBeVisible();
    await expect(page.getByText('Fixed price')).toBeVisible();
    // The price is fixed: the order is not changed here, who pays is a request.
    await expect(page.getByRole('link', { name: 'Change this order' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Change who pays' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('radio', { name: 'The sender pays all of it' }).check();
    await dialog.getByLabel(/Why should it change\?/).fill('The vendor will pay on the phone');
    await dialog.getByRole('button', { name: 'Ask for the change' }).click();
    await expect(
      page.getByText(/The change was asked for\. A senior officer decides it\./),
    ).toBeVisible();
    const request = made(api, 'POST', `/orders/${FIRST.id}/payer-correction`)[0];
    expect(request?.body).toEqual({
      proposed: { payer_intent: 'SENDER_PAYS_FULL' },
      note: 'The vendor will pay on the phone',
    });
    expect(request?.ifMatch).toBe('"o1"');

    // The change is found again by its own page; an account that may not decide is told who does.
    await page.getByRole('link', { name: 'Open the correction' }).click();
    await expect(page.getByText('A senior officer decides this.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);

    // Another officer, on another day or another device: the change is read from the server, and is decided there. The officer who asked does not decide it (the test after this one).
    api.world.principal = IDS.checker;
    api.world.permissions.push('pricing.correction.approve');
    await page.reload();
    await page.getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Yes, approve' }).click();
    await expect(page.getByText('The change was approved.')).toBeVisible();
    await expect(page.getByText('What the approval did')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    expect(api.world.corrections[0]?.state).toBe('APPROVED');
    expect(
      made(api, 'POST', `/payer-corrections/${api.world.corrections[0]?.id ?? ''}/decision`),
    ).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: an address asked for that sends more than the address and the reason, a decision that does not name the terms read, a repricing the officer's key does not allow, a decision on a stale version, a recipient who would pay more approved though nobody can tell them.
  test('an officer asks to send an order to another address, and a senior officer decides it', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/orders/${FIRST.id}`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
      permissions: ['hub.read', 'pricing.read', 'hub.intake.itemize', 'pricing.correction.create'],
    });
    await page.getByRole('button', { name: 'Send to another address' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByLabel(/New address/).fill('5 Adenta Road, behind the church');
    await dialog.getByLabel(/Why the address changes/).fill('The recipient gave it again');
    await dialog.getByRole('button', { name: 'Ask a senior officer' }).click();
    await expect(
      page.getByText('Asked. A senior officer will decide. The price stays the same.'),
    ).toBeVisible();
    const request = made(api, 'POST', `/orders/${FIRST.id}/terms-change`)[0];
    expect(request?.body).toEqual({
      location: { address: '5 Adenta Road, behind the church' },
      note: 'The recipient gave it again',
    });
    expect(request?.ifMatch).toBe('"o1"');

    // The request is found again by its own page; an account that may not decide is told who does.
    await page.getByRole('link', { name: 'Open the request' }).click();
    await expect(page.getByText('A senior officer decides this.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);

    // A senior officer, on another device: the request is read from the server, and decided there, on the terms read.
    api.world.principal = IDS.checker;
    api.world.permissions.push('pricing.correction.approve');
    await page.reload();
    await expect(
      page.getByText('Same price. The new address is in the same service area'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Yes, approve' }).click();
    await expect(page.getByText('The change of address was approved.')).toBeVisible();
    const id = api.world.termsChanges[0]?.id ?? '';
    const decision = made(api, 'POST', `/order-terms-changes/${id}/decision`)[0];
    expect(decision?.body).toMatchObject({ decision: 'APPROVE' });
    expect((decision?.body as { reviewed_terms?: string }).reviewed_terms).toMatch(
      /^[0-9a-f]{64}$/,
    );
    expect(api.world.termsChanges[0]?.state).toBe('APPROVED');

    // The order now says where it goes, beside the price that was fixed.
    await page.goto(`/orders/${FIRST.id}`);
    await expect(page.getByText('The address has been changed once.')).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  test('a price that changes what the recipient pays is approved, and the change says who is told and what became of it', async ({
    page,
  }) => {
    const { api } = await open(page, '/', {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
      permissions: [...SENIOR_KEYS, ...REPRICE_KEYS],
      termsChanges: [
        {
          id: TERMS_ID,
          orderId: FIRST.id,
          state: 'REQUESTED',
          address: '7 Kasoa Main Road',
          note: 'Wrong town',
          version: 1,
          requestedBy: IDS.checker,
        },
      ],
    });
    await menuEntry(page, 'Changes of address').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Changes of address' })).toBeFocused();
    await page.getByRole('button', { name: new RegExp(`Open the change: ${FIRST.code}`) }).click();
    await expect(page.getByText('GH₵45.00 more').first()).toBeVisible();
    await page.getByRole('button', { name: 'Approve' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'Yes, approve' }).click();
    await expect(page.getByText('The change of address was approved.')).toBeVisible();
    expect(api.world.termsChanges[0]?.state).toBe('APPROVED');
    // The queue's panel gives way to the word that it was approved (a decided change leaves the Waiting view); the change's own page tells who was told. The notice of the recipient, whose share moved, was written with the decision and is waiting to be relayed: the page says so and draws no number, text or code.
    await page.goto(`/order-terms-changes/${TERMS_ID}`);
    await expect(page.getByText('The recipient’s text is waiting to be sent.')).toBeVisible();
    // The sender pays nothing after this change (the captured answer), so no notice was written for the sender and none is drawn.
    await expect(page.getByText(/The sender’s/)).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
  });

  test('an officer who may not ask for repricing is told so in plain words when the address crosses a service area', async ({
    page,
  }) => {
    await open(page, `/orders/${FIRST.id}`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
      permissions: ['hub.read', 'pricing.read', 'hub.intake.itemize', 'pricing.correction.create'],
    });
    await page.getByRole('button', { name: 'Send to another address' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByLabel(/New address/).fill('7 Kasoa Main Road');
    await dialog.getByLabel(/Why the address changes/).fill('Wrong town');
    await dialog.getByRole('button', { name: 'Ask a senior officer' }).click();
    await expect(
      dialog.getByText(
        /Your account can’t ask for an order to go to an address in another service area./,
      ),
    ).toBeVisible();
  });

  test('the checker’s queue lists what waits, in the server’s amounts, and the menu leads to it', async ({
    page,
  }) => {
    const { api } = await open(page, '/', {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1)],
      permissions: [
        'hub.read',
        'pricing.read',
        'pricing.correction.create',
        'pricing.correction.approve',
      ],
      corrections: [
        {
          id: '0f0f0f0f-0000-4000-8000-000000000001',
          orderId: FIRST.id,
          state: 'REQUESTED',
          intent: 'SENDER_PAYS_FULL',
          note: 'The vendor pays by phone',
          version: 1,
          requestedBy: IDS.checker,
        },
      ],
    });
    await menuEntry(page, 'Who pays').click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Changes of who pays' }),
    ).toBeFocused();
    const table = page.getByRole('table', { name: 'Changes of who pays' });
    await expect(table.getByText(FIRST.code)).toBeVisible();
    await expect(
      table.getByText('The sender pays GH₵35.00 and the recipient pays GH₵0.00.'),
    ).toBeVisible();
    await page.getByRole('button', { name: new RegExp(`Open the change: ${FIRST.code}`) }).click();
    await page.getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Yes, approve' }).click();
    await expect(page.getByText('The change was approved.')).toBeVisible();
    expect(api.world.corrections[0]?.state).toBe('APPROVED');
    expect(api.world.orders[0]?.sender).toBe(3500);
  });
});

test.describe('changing an order that is not confirmed', () => {
  const EARLY = storedOrder(2, { status: 'EARLY_QUOTE', size: 'SMALL', price: 3500 });
  // The orders of the world are fresh for each test: the stand-in changes them.
  const early = () => storedOrder(2, { status: 'EARLY_QUOTE', size: 'SMALL', price: 3500 });

  // Break caught: the whole order sent for a one-field change, a change made with no reason, a save that is not on the terms read, and a landing that does not say the order was changed.
  test('only what was changed is sent, with the reason, and the officer lands on the order told it was changed', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/orders/${EARLY.id}/amend`, {
      vendorState: 'ITEMIZING',
      orders: [storedOrder(1), early()],
    });
    await expect(
      page.getByRole('heading', { level: 1, name: `Change order ${EARLY.code}` }),
    ).toBeVisible();
    await expect(page.getByLabel('Recipient’s name')).toHaveValue('Ama Mensah');
    await page.getByRole('radio', { name: 'Large' }).check();
    await page
      .getByLabel(/Why are you changing this order\?/)
      .fill('The parcel is bigger than its photo showed');
    // The price of the change comes by itself, beside the one the order holds now; the reason is the save's, never the price's.
    await expect(page.getByText('Price it holds now')).toBeVisible();
    await expect(page.getByText('GH₵50.00').first()).toBeVisible();
    expect(made(api, 'POST', `/orders/${EARLY.id}/amendment-preview`).at(-1)?.body).toEqual({
      size_class: 'LARGE',
    });

    await pressSave(page, 'Save the change at GH₵50.00');
    await expect(page).toHaveURL(`/orders/${EARLY.id}`);
    await expect(page.getByText(`Order ${EARLY.code} was changed.`)).toBeVisible();
    // The order is read again as it now stands, with the change in its history and no word of the values.
    await expect(
      page.getByText('Fixed price').or(page.getByText('Calculated price (not fixed)')),
    ).toBeVisible();
    await expect(page.getByText('Changed: the size.')).toBeVisible();
    await expect(
      page.getByText(/Reason: The parcel is bigger than its photo showed/),
    ).toBeVisible();
    const save = made(api, 'PATCH', `/orders/${EARLY.id}`)[0];
    expect(save?.ifMatch).toBe('"o1"');
    expect(save?.body).toMatchObject({
      size_class: 'LARGE',
      note: 'The parcel is bigger than its photo showed',
    });
    for (const never of ['recipient', 'lane', 'price', 'total'])
      expect(save?.body).not.toHaveProperty(never);
    // The prompt that asks before leaving a form with unsaved work did not stand in the way of a saved one.
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

/** What a screen is opened with: the world the stand-in starts from, and what the screen says when it is ready. */
interface Screen {
  readonly name: string;
  readonly path: string;
  readonly world: () => Partial<World>;
  readonly ready: (page: Page) => Locator;
  /** What is done on the page before it is read: the review of a price is a state of the form. */
  readonly then?: (page: Page) => Promise<void>;
  /** The refusal the state is made of, as the browser logs it (the status): the one problem of the page that is expected (a price that changed at the save is a refused save). */
  readonly refused?: string;
}

const TERMS_ID = '0f0f0f0f-0000-4000-8000-0000000000a1';
const TERMS_ID_2 = '0f0f0f0f-0000-4000-8000-0000000000a2';
/** The keys of controlled repricing (MSC-DEC-207): to ask and to decide a change of address that crosses a service area. */
const REPRICE_KEYS = ['pricing.reprice.request', 'pricing.reprice.approve'];

const SENIOR_KEYS = [
  'hub.read',
  'hub.intake.itemize',
  'hub.intake.close',
  'hub.intake.close_exception',
  'pricing.read',
  'pickup.read',
  'pricing.correction.create',
  'pricing.correction.approve',
  // A senior officer reviews an arrival that was taken back (D-S7-11).
  'hub.osd.adjudicate',
];
const heading = (page: Page, name: string): Locator =>
  page.getByRole('heading', { level: 1, name });
const allMade = (): Partial<World> => ({
  vendorState: 'ITEMIZING',
  orders: [
    storedOrder(1),
    storedOrder(2, { size: 'MEDIUM', price: 4000 }),
    storedOrder(3, { size: 'LARGE', price: 5000 }),
  ],
  permissions: SENIOR_KEYS,
});
const firstMade = (): Partial<World> => ({
  vendorState: 'ITEMIZING',
  orders: [storedOrder(1)],
  permissions: SENIOR_KEYS,
});
/** A vendor whose check-in is open, with its three parcels not here yet (D-D6): the orders are made from the photos. */
const checkingIn = (): Partial<World> => ({
  vendorState: 'AWAITING_COUNT',
  parcelStates: new Map<number, ParcelState>([
    [1, 'EXPECTED'],
    [2, 'EXPECTED'],
    [3, 'EXPECTED'],
  ]),
  permissions: SENIOR_KEYS,
});
/** The same vendor once its check-in is final: two parcels are here and the third is missing, and its order (made from the photo) stays as the order of a parcel that is missing. */
const withAMissingParcel = (writtenOff: boolean): Partial<World> => ({
  vendorState: writtenOff ? 'ITEMIZING' : 'RECONCILIATION_REQUIRED',
  parcelStates: new Map<number, ParcelState>([
    [1, 'ARRIVED'],
    [2, 'ARRIVED'],
    [3, 'MISSING'],
  ]),
  writtenOff,
  orders: [
    storedOrder(1),
    storedOrder(2, { size: 'MEDIUM', price: 4000 }),
    storedOrder(3, { status: 'EARLY_QUOTE' }),
  ],
  permissions: SENIOR_KEYS,
});
/** A vendor counted without photos (nine parcels counted) with the given number of orders made: its orders are for no parcel, and the count is all it knows of them (D-S7-3). */
const blindMade = (orders: number): Partial<World> => ({
  mode: 'BLIND_COUNT',
  parcelCount: 9,
  vendorState: 'ITEMIZING',
  orders: Array.from({ length: orders }, (_, index) =>
    storedOrder(index + 1, { parcelless: true }),
  ),
  permissions: SENIOR_KEYS,
});

const SCREENS: readonly Screen[] = [
  {
    // The first view (the vendors waiting for a first order) is empty here and says where the others are.
    name: 'the queue of the vendors with orders to make, with nothing waiting',
    path: '/orders-to-make',
    world: allMade,
    ready: (page) => page.getByText(/Vendors whose orders are being made are under Being worked\./),
  },
  {
    // A table where it fits and a card for each vendor where it does not: the vendor is found by its name, in whichever it is drawn.
    name: 'the queue of the vendors with orders to make, with a vendor being worked',
    path: '/orders-to-make',
    world: allMade,
    ready: (page) => page.getByRole('main').getByText('Kente Crafts').first(),
    then: async (page) => {
      await page.getByRole('tab', { name: 'Being worked' }).click();
    },
  },
  {
    // The vendors that wait for a senior officer (D-S7-7): why, and the act of that reason for the senior who holds its key.
    name: 'the queue of the vendors with orders to make, the view of the vendors that need a senior',
    path: '/orders-to-make',
    world: () => ({ ...firstMade(), seniorNeeded: 'ARRIVAL_TAKEN_BACK', permissions: SENIOR_KEYS }),
    ready: (page) => page.getByRole('link', { name: 'Review the vendor: Kente Crafts' }),
    then: async (page) => {
      await page.getByRole('tab', { name: 'Needs a senior' }).click();
    },
  },
  {
    name: 'the orders of a vendor',
    path: ORDERS,
    world: firstMade,
    ready: (page) => heading(page, 'Orders for Kente Crafts'),
  },
  {
    name: 'an order',
    path: `/orders/${FIRST.id}`,
    world: firstMade,
    ready: (page) => heading(page, FIRST.code),
  },
  {
    name: 'the checker’s queue',
    path: '/payer-corrections',
    world: () => ({
      ...firstMade(),
      corrections: [
        {
          id: '0f0f0f0f-0000-4000-8000-000000000001',
          orderId: FIRST.id,
          state: 'REQUESTED',
          intent: 'SENDER_PAYS_FULL',
          note: 'The vendor pays by phone',
          version: 1,
          requestedBy: IDS.checker,
        },
      ],
    }),
    ready: (page) => heading(page, 'Changes of who pays'),
  },
  {
    name: 'the queue of the changes of address',
    path: '/order-terms-changes',
    world: () => ({
      ...firstMade(),
      permissions: [...SENIOR_KEYS, ...REPRICE_KEYS],
      termsChanges: [
        {
          id: TERMS_ID,
          orderId: FIRST.id,
          state: 'REQUESTED',
          address: '5 Adenta Road, behind the church',
          note: 'The recipient gave it again',
          version: 1,
          requestedBy: IDS.checker,
        },
        {
          id: TERMS_ID_2,
          orderId: FIRST.id,
          state: 'REQUESTED',
          address: '7 Kasoa Main Road',
          note: 'Wrong town',
          version: 1,
          requestedBy: IDS.checker,
        },
      ],
    }),
    ready: (page) => heading(page, 'Changes of address'),
  },
  {
    name: 'one change of address',
    path: `/order-terms-changes/${TERMS_ID}`,
    world: () => ({
      ...firstMade(),
      permissions: [...SENIOR_KEYS, ...REPRICE_KEYS],
      termsChanges: [
        {
          id: TERMS_ID,
          orderId: FIRST.id,
          state: 'REQUESTED',
          address: '7 Kasoa Main Road',
          note: 'Wrong town',
          version: 1,
          requestedBy: IDS.checker,
        },
      ],
    }),
    ready: (page) => page.getByRole('button', { name: 'Approve' }),
  },
  {
    name: 'an order with the request for another address open',
    path: `/orders/${FIRST.id}`,
    world: () => ({ ...firstMade(), permissions: [...SENIOR_KEYS, ...REPRICE_KEYS] }),
    ready: (page) => page.getByRole('alertdialog'),
    then: async (page) => {
      await page.getByRole('button', { name: 'Send to another address' }).click();
    },
  },
  {
    name: 'an order sent to another address',
    path: `/orders/${FIRST.id}`,
    world: () => {
      const made = firstMade();
      const [first, ...rest] = made.orders ?? [];
      return {
        ...made,
        orders:
          first === undefined
            ? rest
            : [
                {
                  ...first,
                  terms: {
                    address: '5 Adenta Road, behind the church',
                    adjustments: [{ id: TERMS_ID, kind: 'ROUTE_ONLY', delta: 0 }],
                  },
                },
                ...rest,
              ],
      };
    },
    ready: (page) => page.getByText('The address has been changed once.'),
  },
  {
    name: 'the close of a vendor',
    path: `/intakes/${VENDOR}/close`,
    world: allMade,
    ready: (page) => heading(page, 'Close Kente Crafts'),
  },
  {
    name: 'the summary of a closed vendor',
    path: `/intakes/${VENDOR}/summary`,
    world: () => ({ ...allMade(), vendorState: 'CLOSED' }),
    ready: (page) => heading(page, 'Summary for Kente Crafts'),
  },
  {
    name: 'the closes that left work',
    path: '/closed-vendors',
    world: allMade,
    ready: (page) => heading(page, 'Closed with parcels left'),
  },
  {
    name: 'the change of an order that is not confirmed',
    path: `/orders/${EARLY_ID}/amend`,
    world: () => ({
      ...firstMade(),
      orders: [
        storedOrder(1),
        storedOrder(2, { status: 'EARLY_QUOTE', size: 'SMALL', price: 3500 }),
      ],
    }),
    ready: (page) => heading(page, 'Change order ACC-OR-4HJ5KM'),
  },
  {
    name: 'the form of an order',
    path: NEW_ORDER,
    world: firstMade,
    ready: (page) => heading(page, 'Make an order for parcel 2'),
  },
  {
    // The price beside the form is what an officer reads most carefully before the one save.
    name: 'the form of an order with its price beside it',
    path: NEW_ORDER,
    world: firstMade,
    ready: (page) => page.getByRole('button', { name: /^Save the order at / }),
    then: async (page) => {
      await expect(heading(page, 'Make an order for parcel 2')).toBeVisible();
      await fillIn(page);
    },
  },
  {
    // The price changed under the officer's hand: the old figure beside the new, and a save that says the new one.
    name: 'the form of an order after its price changed at the save',
    path: NEW_ORDER,
    world: () => ({ ...firstMade(), repriceOnce: 5500 }),
    refused: '409',
    ready: (page) => page.getByRole('button', { name: 'Save at GH₵55.00' }),
    then: async (page) => {
      await expect(heading(page, 'Make an order for parcel 2')).toBeVisible();
      await fillIn(page);
      await pressSave(page, /^Save the order at /);
    },
  },
  {
    // A vendor counted without photos has no parcel to show the order on: the code is what goes on the parcel, large, with where the vendor stands in its count and the orders made last (D-S7-3).
    name: 'the saved order of a vendor counted without photos',
    path: NEW_ORDER,
    world: () => blindMade(3),
    ready: (page) => page.getByText('Write this code on the parcel.'),
    then: async (page) => {
      await fillIn(page);
      await pressSave(page, /^Save the order at /);
    },
  },
  {
    name: 'an order with the correction of its recipient open',
    path: `/orders/${FIRST.id}`,
    world: firstMade,
    ready: (page) => page.getByRole('alertdialog'),
    then: async (page) => {
      await page.getByRole('button', { name: 'Correct the recipient' }).click();
    },
  },
  {
    // One change of who pays, with the decision to be made by a checker.
    name: 'one change of who pays',
    path: '/payer-corrections/0f0f0f0f-0000-4000-8000-000000000001',
    world: () => ({
      ...firstMade(),
      corrections: [
        {
          id: '0f0f0f0f-0000-4000-8000-000000000001',
          orderId: FIRST.id,
          state: 'REQUESTED',
          intent: 'SENDER_PAYS_FULL',
          note: 'The vendor pays by phone',
          version: 1,
          requestedBy: IDS.checker,
        },
      ],
    }),
    // The page of a change is the checker's queue with the change open: the heading is the queue's, and the change is there by the decision it waits for.
    ready: (page) => page.getByRole('button', { name: 'Approve' }),
  },
  // What Run G1 built (Part 2): each state at the three widths, with axe.
  {
    // D-S7-12: the parcels the officer is waiting on the vendor's details for, under a tab of their own, with the note.
    name: 'the vendor’s orders, the tab of the parcels that wait for the vendor’s details',
    path: ORDERS,
    world: () => ({
      waiting: new Map([[1, { since: '2026-11-03T08:12:00.000Z', note: 'Called the vendor' }]]),
    }),
    // The note is drawn in the table, or in the card of the row where the table gives way to cards: whichever is on the screen.
    ready: (page) => page.getByText('Called the vendor').filter({ visible: true }),
    then: async (page) => {
      await page.getByRole('tab', { name: /Waiting for the vendor’s details/ }).click();
    },
  },
  {
    name: 'the form of a parcel marked as waited on',
    path: `${NEW_ORDER}?parcel=${parcelIdOf(1)}`,
    world: () => ({
      waiting: new Map([[1, { since: '2026-11-03T08:12:00.000Z', note: 'Called the vendor' }]]),
    }),
    ready: (page) => page.getByText('You are waiting for the vendor’s details for this parcel.'),
  },
  {
    // D-S7-5: the zone choice for an address no zone matches.
    name: 'the zone choice for an address no zone matches',
    path: NEW_ORDER,
    world: () => ({}),
    ready: (page) => page.getByRole('group', { name: /Which zone is it\?/ }),
    // The price check that told the address matches no zone is the refusal this state is made of.
    refused: '422',
    then: async (page) => {
      await page.getByLabel('Recipient’s name').fill('Kofi Asante');
      await page.getByLabel('Recipient’s phone').fill('024 765 4321');
      await page.getByLabel('Delivery address').fill('Nowhere Lane, Kumasi');
      await page.getByRole('radio', { name: 'Medium' }).check();
    },
  },
  {
    // The price could not be checked (a fault of the server): the column says so, keeps the entries and offers the check again.
    name: 'the form when the price could not be checked',
    path: NEW_ORDER,
    world: () => ({ previewFault: { kind: 'server' as const, times: 1, retryAfterSeconds: 0 } }),
    ready: (page) => page.getByRole('button', { name: 'Check the price again' }),
    then: async (page) => {
      await fillIn(page);
    },
    refused: '500',
  },
  {
    // A refusal that removes the save, told beside the save (item 8).
    name: 'the form when a parcel was ordered meanwhile, the refusal beside the save',
    path: `${NEW_ORDER}?parcel=${parcelIdOf(1)}`,
    world: () => ({ takenAtSave: 1 }),
    ready: (page) => page.locator('[data-refusal]'),
    then: async (page) => {
      await fillIn(page);
      await pressSave(page, 'Save the order at GH₵40.00');
    },
    refused: '409',
  },
  {
    // D-S7-14: the parcel's photo as a tile on the order's page.
    name: 'an order with the photo of its parcel',
    path: `/orders/${FIRST.id}`,
    world: firstMade,
    ready: (page) => page.getByRole('button', { name: 'Photo of the parcel' }),
  },
  {
    name: 'an order with the photo of its parcel opened whole',
    path: `/orders/${FIRST.id}`,
    world: firstMade,
    ready: (page) => page.getByRole('dialog', { name: 'Photo of the parcel' }),
    then: async (page) => {
      // The tile is waited for before it is pressed, as the test that opens it does: a press that lands as the page settles opens nothing (seen once each, under load, on Firefox and the development server).
      const tile = page.getByRole('button', { name: 'Photo of the parcel' });
      await expect(tile).toBeVisible();
      await tile.click();
    },
  },
  {
    name: 'the change of an order with the photo of its parcel beside the form',
    path: `/orders/${EARLY_ID}/amend`,
    world: () => ({
      vendorState: 'ITEMIZING' as const,
      orders: [
        storedOrder(1),
        storedOrder(2, { status: 'EARLY_QUOTE', size: 'SMALL', price: 3500 }),
      ],
    }),
    ready: (page) => page.getByRole('button', { name: 'Photo of the parcel' }),
  },
  {
    // D-S7-1 and Part 2 item 7: the correction dialog with a refused phone, marked on the phone.
    name: 'the correction of the recipient with a refused phone',
    path: `/orders/${FIRST.id}`,
    world: firstMade,
    ready: (page) =>
      page
        .getByRole('alertdialog')
        .getByText('That doesn’t look like a phone number. Check the digits.'),
    then: async (page) => {
      await page.getByRole('button', { name: 'Correct the recipient' }).click();
      const dialog = page.getByRole('alertdialog');
      await dialog.getByLabel(/Recipient’s phone/).fill('not a number');
      await dialog.getByLabel(/Why are you correcting this\?/).fill('A typo');
      await dialog.getByRole('button', { name: 'Save the correction' }).click();
    },
    refused: '400',
  },
  {
    // D-D6, Run G2: the way in to the early orders from Orders to make.
    name: 'the queue of the vendors with orders to make, the view of the vendors being checked in',
    path: '/orders-to-make',
    world: checkingIn,
    ready: (page) => page.getByRole('link', { name: 'Start orders from the photos: Kente Crafts' }),
    then: async (page) => {
      await page.getByRole('tab', { name: 'Being checked in' }).click();
    },
  },
  {
    name: 'the orders of a vendor whose check-in is open, with an order made from a photo',
    path: ORDERS,
    world: () => ({ ...checkingIn(), orders: [storedOrder(1, { status: 'EARLY_QUOTE' })] }),
    // A table where it fits and a card for each parcel where it does not (at 320 px): the heading is in both.
    ready: (page) => heading(page, 'Orders for Kente Crafts'),
  },
  {
    name: 'the saved screen of an order made from a photo, with the next order offered',
    path: `${NEW_ORDER}?parcel=${parcelIdOf(1)}`,
    world: checkingIn,
    then: async (page) => {
      await fillIn(page);
      await pressSave(page, /^Save the order at /);
    },
    ready: (page) => page.getByRole('link', { name: 'Make the next order' }),
  },
  {
    name: 'an order that waits for its parcel',
    path: `/orders/${storedOrder(1).id}`,
    world: () => ({ ...checkingIn(), orders: [storedOrder(1, { status: 'EARLY_QUOTE' })] }),
    ready: (page) => heading(page, storedOrder(1).code),
  },
  {
    name: 'the order of a parcel that is missing',
    path: `/orders/${storedOrder(3).id}`,
    world: () => withAMissingParcel(false),
    ready: (page) =>
      page.getByText('Parcel missing — this order will not go out unless the parcel is found.'),
  },
  {
    name: 'the order of a parcel that was not received',
    path: `/orders/${storedOrder(3).id}`,
    world: () => withAMissingParcel(true),
    ready: (page) =>
      page.getByText(
        'Parcel not received — the order stays on record, with no price to pay, and will not go out.',
      ),
  },
  {
    name: 'the orders of a vendor with a parcel missing, waiting for a senior officer',
    path: `${ORDERS}?view=all`,
    world: () => withAMissingParcel(false),
    ready: (page) =>
      page.getByText(
        /A senior officer is deciding what to do about the missing or damaged parcels\./,
      ),
  },
  {
    name: 'the queue of the vendors with orders to make, a vendor counted without photos named by its vendor',
    path: '/orders-to-make',
    world: () => ({ mode: 'BLIND_COUNT' as const, vendorState: 'ITEMIZING' as const }),
    ready: (page) => page.getByRole('link', { name: 'Fixture Sender' }),
    then: async (page) => {
      await page.getByRole('tab', { name: 'Being worked' }).click();
    },
  },
];

/**
 * The eight views of a vendor's orders (Run K; the Product Owner's condition of 28 November 2026): *Needs an order*, *Waiting for the vendor's details*, *Not here yet*, *Waiting for its parcel*, *Confirmed*, *Payment due*,
 * *Missing* and *All* are all reachable on a tablet and on a desktop: each is drawn inside the window (never cut off at the side), nothing is drawn over it, and a press on it selects that view and no other.
 */
test.describe('the eight views of a vendor’s orders are all reachable', () => {
  const VIEWS = [
    /^Needs an order/,
    /^Waiting for the vendor’s details/,
    /^Not here yet/,
    /^Waiting for its parcel/,
    /^Confirmed/,
    /^Payment due/,
    /^Missing/,
    /^All/,
  ] as const;
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 768, height: 1024 },
  ]) {
    // Break caught: a view that cannot be reached because the row of views is wider than the screen (the last ones cut off at the side with no way to them), one that another element covers, or a press that selects another.
    test(`every view can be pressed and selects itself, at ${String(viewport.width)} px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      const { api, watch } = await open(page, ORDERS, firstMade());
      await expect(heading(page, 'Orders for Kente Crafts')).toBeVisible();
      const tabs = page.getByRole('tab');
      await expect(tabs).toHaveCount(VIEWS.length);
      for (const name of VIEWS) {
        const tab = page.getByRole('tab', { name });
        const where = await tab.boundingBox();
        expect(where, `${String(name)} is drawn`).not.toBeNull();
        expect(where?.x ?? -1, `${String(name)} starts inside the window`).toBeGreaterThanOrEqual(
          0,
        );
        expect(
          (where?.x ?? 0) + (where?.width ?? 0),
          `${String(name)} ends inside the window`,
        ).toBeLessThanOrEqual(viewport.width);
        // A trial click does everything a click does but the press, and fails when another element would receive it.
        await tab.click({ trial: true, timeout: 4000 });
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('tab', { selected: true })).toHaveCount(1);
      }
      expect(await overflowOf(page), 'it scrolls sideways').toBeLessThanOrEqual(0);
      expect(api.unexpected).toEqual([]);
      expect(watch.problems).toEqual([]);
    });
  }
});

test.describe('the screens at the verified widths', () => {
  for (const viewport of VIEWPORTS) {
    for (const screen of SCREENS) {
      // Break caught: a screen that scrolls sideways, cuts a label off, or has a WCAG 2.2 A or AA violation. One test for each screen and width, so that a screen that loads slowly (the development server serves every
      // module of a page on its own) is judged on its own and never on the time the others took.
      test(`${screen.name} has no violation, no sideways scrolling and no cut-off control at ${String(viewport.width)} px`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport);
        const { api, watch } = await open(page, screen.path, screen.world());
        await screen.then?.(page);
        await expect(screen.ready(page)).toBeVisible();
        expect(await wcagViolations(page)).toEqual([]);
        expect(await overflowOf(page), 'it scrolls sideways').toBeLessThanOrEqual(0);
        expect(await clippedControls(page), 'a control is cut off').toEqual([]);
        await expectNoTableScrollsSideways(page);
        await expect(page.getByText(DIAGNOSTIC)).toHaveCount(0);
        expect(api.unexpected).toEqual([]);
        // The one refusal a state is made of is expected, and nothing else.
        expect(
          watch.problems.filter(
            (problem) => screen.refused === undefined || !problem.includes(screen.refused),
          ),
        ).toEqual([]);
      });
    }
  }
});

/** The least space the acts that follow what a page says keep above them, in pixels: the token `--space-3`, the gap of a thumb. */
const LEAST_SPACE_ABOVE_ACTS = 12;

/** How far below the element above them the acts are drawn, in pixels. */
const spaceAboveTheActs = (acts: Locator): Promise<number> =>
  acts.evaluate((element) => {
    const above = element.previousElementSibling;
    return above === null
      ? Number.NaN
      : element.getBoundingClientRect().top - above.getBoundingClientRect().bottom;
  });

// Break caught (found by looking at the pictures of Run F; the checks of text and of axe cannot see a gap): the acts that follow the facts of a record or the note of a page, in a flow that spaces nothing, drawn
// against the line above them, so that the buttons of a decision touched the last fact.
test.describe('the buttons that follow what a page says', () => {
  test('the buttons that decide a change of who pays do not touch the facts above them', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/payer-corrections/${CORRECTION_ID}`, {
      ...firstMade(),
      corrections: [
        {
          id: CORRECTION_ID,
          orderId: FIRST.id,
          state: 'REQUESTED',
          intent: 'SENDER_PAYS_FULL',
          note: 'The vendor pays by phone',
          version: 1,
          requestedBy: IDS.checker,
        },
      ],
    });
    await expect(page.getByRole('button', { name: 'Approve' })).toBeVisible();
    expect(await spaceAboveTheActs(page.locator('.orders-saved__acts'))).toBeGreaterThanOrEqual(
      LEAST_SPACE_ABOVE_ACTS,
    );
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  test('the way back under the note of an order that cannot be changed does not touch the note', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/orders/${FIRST.id}/amend`, firstMade());
    await expect(page.locator('.orders-saved__acts')).toBeVisible();
    expect(await spaceAboveTheActs(page.locator('.orders-saved__acts'))).toBeGreaterThanOrEqual(
      LEAST_SPACE_ABOVE_ACTS,
    );
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  test('the buttons of a vendor closed with parcels left do not touch the note above them', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/closed-vendors', allMade());
    await page.getByRole('button', { name: /^Open the vendor: / }).click();
    const acts = page.getByRole('dialog').locator('.orders-saved__acts');
    await expect(acts).toBeVisible();
    expect(await spaceAboveTheActs(acts)).toBeGreaterThanOrEqual(LEAST_SPACE_ABOVE_ACTS);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('a vendor counted without photos', () => {
  // Break caught: a saved order that does not say what goes on the parcel (the officer copies a code from a small line), a place in the count taken from the page and not from the server, a list that is not the last
  // orders, an order made for a parcel that does not exist, and "Make the next order" that brings the saved screen back (D-S7-3).
  test('after an order the code is large with what to do with it, the place in the count and the last orders are the server’s, and the next form is empty', async ({
    page,
  }) => {
    const { api, watch } = await open(page, NEW_ORDER, blindMade(3));
    await fillIn(page);
    await pressSave(page, /^Save the order at /);

    await expect(page.getByText('Order ACC-OR-8STVWX is saved.')).toBeVisible();
    await expect(page.getByText('Write this code on the parcel.')).toBeVisible();
    await expect(page.locator('.orders-blind__code')).toHaveText('ACC-OR-8STVWX');
    // Both numbers are the server's: the orders made and the parcels counted.
    await expect(page.getByText('Order 4 of 9 for this vendor.')).toBeVisible();
    const last = page.locator('.orders-blind__list li');
    await expect(last).toHaveCount(4);
    await expect(last.last()).toContainText('ACC-OR-8STVWX');
    // The order was made for no parcel, and the page named none.
    const saved = made(api, 'POST', `/hub-intakes/${VENDOR}/orders`);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.body).not.toHaveProperty('parcel_id');
    expect(api.world.orders).toHaveLength(4);

    // The form for the next order is the form again, empty, and not the screen of the order just saved.
    await page.getByRole('link', { name: 'Make the next order' }).click();
    await expect(page.getByLabel('Recipient’s name')).toHaveValue('');
    await expect(page.getByText(/is saved\.$/)).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a vendor that is told it has more orders to make than parcels it counted, or told it is done while it is not: the last order of the count says so and offers the close.
  test('the last order of the count leaves nothing to make, and the screen offers the close', async ({
    page,
  }) => {
    const { api, watch } = await open(page, NEW_ORDER, blindMade(8));
    await fillIn(page);
    await pressSave(page, /^Save the order at /);
    await expect(page.getByText('Order 9 of 9 for this vendor.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Make the next order' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Close this vendor' })).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('the queue of the vendors with orders to make, as the list counts it', () => {
  // Break caught: a row that cannot say how many orders are made and how many parcels are still to order (the officer opens every vendor to find out), or a count the page works out for itself and not the list's own (D-S7-6).
  test('a row says how many orders are made and how many parcels are still to order, as the list counted them', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/orders-to-make', firstMade());
    await page.getByRole('tab', { name: 'Being worked' }).click();
    await expect(
      page
        .getByRole('table', { name: 'Vendors with orders to make' })
        .getByText('1 made, 2 to make'),
    ).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a vendor that waits for a senior drawn among the others with no view of its own, a reason the page makes up, or an act offered to an account that does not hold the key of that reason (D-S7-7).
  test('the vendors that wait for a senior are a view of their own, say why, and give the act to the senior alone', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/orders-to-make', {
      ...firstMade(),
      seniorNeeded: 'ARRIVAL_TAKEN_BACK',
      permissions: SENIOR_KEYS,
    });
    await page.getByRole('tab', { name: 'Needs a senior' }).click();
    const table = page.getByRole('table', { name: 'Vendors with orders to make' });
    await expect(
      table.getByText('An arrival was taken back. A senior officer reviews it.'),
    ).toBeVisible();
    expect(
      made(api, 'GET', '/hub-intakes').some((call) => call.search.includes('view=needs_senior')),
    ).toBe(true);
    // The senior's act leads to the decision of that vendor, where a taken-back arrival is reviewed (D-S7-11: the close with an exception stays on the close page, and is no reason to be listed here).
    await page.getByRole('link', { name: 'Review the vendor: Kente Crafts' }).click();
    await expect(page).toHaveURL(`/intakes/${VENDOR}/discrepancy`);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: the act of a senior offered to an officer who cannot decide it, or an officer left to look for who can.
  test('an officer who cannot decide it is told who does, and is given no act', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/orders-to-make', {
      ...firstMade(),
      seniorNeeded: 'ARRIVAL_TAKEN_BACK',
      permissions: SENIOR_KEYS.filter((key) => key !== 'hub.osd.adjudicate'),
    });
    await page.getByRole('tab', { name: 'Needs a senior' }).click();
    const table = page.getByRole('table', { name: 'Vendors with orders to make' });
    await expect(table.getByText('A senior officer decides.')).toBeVisible();
    await expect(page.getByRole('link', { name: /Review the vendor/ })).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (Run G1, D-S7-11): a vendor whose parcels still need an order listed as needing a senior, and told to an officer as "A senior officer decides" when the officer's own work is the order of its parcels; and a column that says why in the other two views, where it is empty.
  test('a vendor with parcels still to order is the officer’s: it is not under Needs a senior, and the views that are not that one have no column of reasons', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/orders-to-make', firstMade());
    await page.getByRole('tab', { name: 'Being worked' }).click();
    const table = page.getByRole('table', { name: 'Vendors with orders to make' });
    await expect(table.getByText('1 made, 2 to make')).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Why a senior' })).toHaveCount(0);
    await expect(table.getByText('A senior officer decides.')).toHaveCount(0);
    await page.getByRole('tab', { name: 'Needs a senior' }).click();
    await expect(page.getByText('No vendor is waiting for a senior officer.')).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (found by the sweep at 320 px): a card that tells a senior why a vendor waits and gives no act, because the act of the table is a column of its own that a card does not have; and, as much, a card that
  // leaves an officer without being told who decides.
  for (const account of [
    { name: 'a senior', keys: SENIOR_KEYS },
    { name: 'an officer', keys: SENIOR_KEYS.filter((key) => key !== 'hub.osd.adjudicate') },
  ]) {
    test(`on a narrow screen the card of a vendor that waits for a senior gives ${account.name} what to do about it`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      const { api, watch } = await open(page, '/orders-to-make', {
        ...firstMade(),
        seniorNeeded: 'ARRIVAL_TAKEN_BACK',
        permissions: account.keys,
      });
      await page.getByRole('tab', { name: 'Needs a senior' }).click();
      await expect(
        page
          .getByText('An arrival was taken back. A senior officer reviews it.')
          .filter({ visible: true }),
      ).toBeVisible();
      if (account.keys.includes('hub.osd.adjudicate')) {
        await expect(
          page.getByRole('link', { name: 'Review the vendor: Kente Crafts' }),
        ).toBeVisible();
      } else {
        await expect(
          page.getByText('A senior officer decides.').filter({ visible: true }),
        ).toBeVisible();
        await expect(page.getByRole('link', { name: /Review the vendor/ })).toHaveCount(0);
      }
      expect(api.unexpected).toEqual([]);
      expect(watch.problems).toEqual([]);
    });
  }
});
