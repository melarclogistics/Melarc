import type { Page } from '@playwright/test';
import { expect, test } from './support/guarded-test';

import { decodePainted } from './support/painted';
import { reachableNames, watchPage, wcagViolations } from './support/page';
import { expectShellAround, signOutFromMenu } from './support/shell';
import { expectNoTableScrollsSideways } from './support/tables';
import {
  APPROVER,
  CODE_FORMS,
  CODES,
  device,
  HELD_RUN,
  IDS,
  MAKER,
  OPS_STAFF,
  PLANTED,
  rider,
  SENIOR_OPS,
  stubRiderApi,
  waiting,
  world,
  type RiderApi,
  type World,
} from './support/rider-api';

/**
 * The four rider screens (S0.60) in a real browser: the roster, one rider, the first binding of a device and the page that revokes and
 * replaces it. What jsdom cannot show is here: the enrolment code **as the browser painted it**, decoded by an independent decoder from a
 * screenshot, and every place the code could be left in a real page (the text, an attribute, a storage, the address, the title); a document that
 * is left and restored by the browser's history; the clock running past the code's end; the native modal dialog of the report of a loss (the page
 * behind it inert, Tab kept inside it, focus given back); the exact headers a real browser sends; times in Accra whatever the machine's zone;
 * and every screen with axe at the verified widths.
 *
 * The same file runs against the production build and against the development server (strict mode runs every effect twice). The API is a small
 * stateful stand-in with a PIN hash, a key and an attestation planted in answers that never carry them, so that a screen which could display one
 * would. The pages hold an enrolment code, so these tests turn tracing, screenshots and video off for their own contexts (playwright.config.ts).
 */
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 320, height: 640 },
] as const;

const QR_NAME = 'QR code for the rider’s handset';
const LONG_NAME = 'Kwabena Owusu-Ansah Boateng Mensah-Darko the Third of Kumasi and Accra Central';
const REGISTER = `/admin/riders/${IDS.esi}/device/register`;
const DEVICE = `/admin/riders/${IDS.kwame}/device`;
/** The record of an active rider and of a suspended one (the stand-in's world has both), where the *Standing* panel of SLICE-009 Milestone B is. */
const KWAME = `/admin/riders/${IDS.kwame}`;
const AMA = `/admin/riders/${IDS.ama}`;
/** The panel of a rider's standing (a region named by its heading): the status in words, the notice of a run in progress and the acts. */
const standingPanel = (page: Page) => page.getByRole('region', { name: 'Standing' });
/** What the officer is told when a rider changed under an act (SLICE-009, Milestone B; approved 6 December 2026, D-09-17). */
const CHANGED = 'This rider changed. Nothing was changed: reload it, then choose again.';

/**
 * Every cell of the table asks for 9.5rem and is kept on one line, as a long name, a long phone or a long status would ask: five columns ask for more than a box of 768 px has, and the lesser columns
 * have to go for it not to scroll sideways. **Nothing else is done to the page**: the table grows wider than its box by itself, and the fit measures again when it does (run 7, Stage 1.3). The helper
 * made the box two pixels wider and then as it was, in one breath, to make the table measure; when both sizes landed in one frame the table measured nothing and the test failed one run in twenty.
 */
async function cannotWrap(page: Page): Promise<void> {
  await page.addStyleTag({
    content:
      '.ui-data-table__table :is(td, th) { white-space: nowrap !important; min-width: 9.5rem !important; }',
  });
}

async function overflowOf(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

/** Opens a path as a person who holds the keys of the stand-in's world would, against a world the test shapes. */
async function open(
  page: Page,
  path: string,
  setup: Partial<World> = {},
): Promise<{ api: RiderApi; watch: ReturnType<typeof watchPage> }> {
  const watch = watchPage(page);
  const api = await stubRiderApi(page, world(setup));
  await page.goto(path);
  return { api, watch };
}

const acts = (api: RiderApi) => api.calls.filter((call) => call.method === 'POST');

const focusedIs = (page: Page, name: string) =>
  expect(page.getByRole('heading', { level: 1, name })).toBeFocused();

/** What has focus, as a person would say it: in a dialog, `outside` it, or `document` for the body (where a browser's own interface lies). */
const focusPlace = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) return 'document';
    return active.closest('dialog') === null ? 'outside' : 'dialog';
  });

const storedAnything = (page: Page): Promise<unknown> =>
  page.evaluate(async () => ({
    local: localStorage.length,
    session: sessionStorage.length,
    cookie: document.cookie,
    databases: (await indexedDB.databases()).length,
    caches: (await caches.keys()).length,
  }));

/** Every place a form of the code could be on a page, by name: the text, the markup, the address, the title, a field, a storage. */
async function whereIsTheCode(page: Page): Promise<string[]> {
  const found = await page.evaluate(
    async (forms) => {
      const holds = (text: string | null | undefined): boolean =>
        forms.some((form) => (text ?? '').includes(form));
      const places: string[] = [];
      if (holds(document.documentElement.outerHTML)) places.push('markup');
      if (holds(document.body.innerText)) places.push('text');
      if (holds(location.href)) places.push('address');
      if (holds(document.title)) places.push('title');
      if (holds(JSON.stringify(history.state ?? null))) places.push('history state');
      if (holds(document.cookie)) places.push('cookie');
      if (holds(JSON.stringify(Object.entries(localStorage)))) places.push('localStorage');
      if (holds(JSON.stringify(Object.entries(sessionStorage)))) places.push('sessionStorage');
      if (
        [...document.querySelectorAll('input, textarea')].some((field) =>
          holds((field as HTMLInputElement).value),
        )
      ) {
        places.push('field');
      }
      if ((await indexedDB.databases()).length > 0) places.push('indexedDB');
      return places;
    },
    [...CODE_FORMS],
  );
  return found;
}

const qr = (page: Page) => page.getByRole('img', { name: QR_NAME });

/** Asks for the first code of the newcomer and waits for the picture. */
async function showFirstCode(page: Page, setup: Partial<World> = {}): Promise<RiderApi> {
  const { api } = await open(page, REGISTER, setup);
  await page.getByRole('button', { name: 'Show the QR code' }).click();
  await expect(qr(page)).toBeVisible();
  return api;
}

test.describe('moving through the screens', () => {
  // Break caught: a navigation that leaves focus where the link was, so that a screen reader says nothing about the new page.
  test('the menu leads to the roster, the rider and the device page, and each step lands on the new page’s heading', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/');

    const menu = page.getByRole('navigation', { name: 'Primary' });
    // The person holds the key of the dispatch reads (`dispatch.read`, with the three of the device), so the menu is what that key opens: My work, the Dispatch group (the confirmation queue, the pool and the delivery runs of SLICE-002, each behind that
    // key) and Riders, in that order, and nothing behind a key the person does not hold.
    await expect(menu.getByRole('link')).toHaveText([
      'My work',
      'Recipient confirmation',
      'Ready pool',
      'Delivery runs',
      'Riders',
    ]);
    await menu.getByRole('link', { name: 'Riders' }).click();
    await expect(page).toHaveURL('/admin/riders');
    await focusedIs(page, 'Riders');
    await expect(menu.getByRole('link', { name: 'Riders' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    await page.getByRole('link', { name: 'Kwame Mensah' }).click();
    await expect(page).toHaveURL(`/admin/riders/${IDS.kwame}`);
    await focusedIs(page, 'Kwame Mensah');
    await page.getByRole('link', { name: 'Revoke or replace the device' }).click();
    await expect(page).toHaveURL(DEVICE);
    await focusedIs(page, 'Revoke or replace a device');
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  test('the first binding is reached from a rider who has held no device', async ({ page }) => {
    const { api, watch } = await open(page, `/admin/riders/${IDS.esi}`);

    await page.getByRole('link', { name: 'Register the first device' }).click();

    await expect(page).toHaveURL(REGISTER);
    await focusedIs(page, 'Register a first device');
    await expect(page.getByText('For Esi Owusu.')).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  test('a person who cannot read the roster sees no entry for it, and is told what the account cannot do', async ({
    page,
  }) => {
    await open(page, '/admin/riders', { permissions: ['staff.read'] });

    await expect(
      page.getByRole('heading', { level: 1, name: 'You do not have access to this page' }),
    ).toBeVisible();
    await expect(
      page.getByText('Your account can’t see riders. Ask an administrator for access.'),
    ).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText('dispatch.read');
    await expect(
      page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Riders' }),
    ).toHaveCount(0);
  });

  // Break caught: the roster naming something other than identity and readiness, or showing what the answer should never have carried.
  test('the roster shows identity and readiness in words, filters by status and by search, and keeps both in the address', async ({
    page,
  }) => {
    const { api } = await open(page, '/admin/riders');

    const table = page.getByRole('table', { name: 'Riders' });
    await expect(table.getByRole('row')).toHaveCount(4);
    const kwame = table.getByRole('row', { name: /Kwame Mensah/ });
    await expect(kwame).toContainText('+233201234567');
    await expect(kwame).toContainText('Set');
    await expect(kwame).toContainText('One active device');
    await expect(kwame).toContainText('Accra Central');
    await expect(table.getByRole('row', { name: /Esi Owusu/ })).toContainText('No active device');

    // The status is a view of the roster (a tab), and the search a field in the filter row.
    await page.getByRole('tab', { name: 'Suspended' }).click();
    await expect(page).toHaveURL('/admin/riders?status=SUSPENDED');
    await expect(table.getByRole('row')).toHaveCount(2);
    await expect(table.getByRole('row', { name: /Ama Boateng/ })).toBeVisible();

    await page.getByRole('tab', { name: 'All' }).click();
    // The status is taken off, and the page has drawn the list without it, before the search is typed, as the step above waits for its own: the page
    // builds the new address from what it last drew, so a search made before that (the development server is slow enough for it) keeps the old status.
    await expect(page).toHaveURL('/admin/riders');
    await expect(table.getByRole('row')).toHaveCount(4);
    // The search is a field in the bar, always there: nothing is opened to find it.
    await expect(page.getByRole('button', { name: 'Filter', exact: true })).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'Search by name or phone' }).fill('  esi  ');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/admin/riders?q=esi');
    await expect(page.getByRole('button', { name: 'Remove filter: Search: esi' })).toBeVisible();
    await expect(table.getByRole('row')).toHaveCount(2);
    const last = api.calls.filter((call) => call.path === '/api/v1/ops/riders').at(-1);
    expect(new URL(`http://x${last?.search ?? ''}`).searchParams.get('q')).toBe('esi');

    // Nothing of what a server should never send reaches the page.
    expect(await page.content()).not.toContain(PLANTED);
  });

  // The roster is drawn by the queue workspace template: a table with every column where the table's own box has room for them (40rem: at 1280 px with the menu open, and at 768 px),
  // and cards under that, each with every fact of the rider, never both in the page. Nothing a server should never send reaches either.
  for (const size of [
    { width: 1280, height: 800 },
    { width: 768, height: 1024 },
  ]) {
    // Break caught: a table squeezed into a room it cannot be read in, a column dropped where nothing else shows it, or a page wider than its window.
    test(`the roster is a table of every column at ${String(size.width)} px, and no cards`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const { api, watch } = await open(page, '/admin/riders');

      const table = page.getByRole('table', { name: 'Riders' });
      await expect(table).toBeVisible();
      await expect(table.getByRole('columnheader')).toHaveText([
        'Rider / phone',
        'Status',
        'PIN',
        'Device',
        'Hub',
      ]);
      await expect(page.getByRole('list', { name: 'Riders' })).toHaveCount(0);
      await expect(table.getByRole('link', { name: 'Kwame Mensah' })).toHaveAttribute(
        'href',
        `/admin/riders/${IDS.kwame}`,
      );
      expect(await overflowOf(page)).toBeLessThanOrEqual(0);
      expect(await page.content()).not.toContain(PLANTED);
      expect(api.unexpected).toEqual([]);
      expect(watch.problems).toEqual([]);
    });
  }

  // Break caught (the Product Owner, 10 November 2026: no table scrolls sideways): a roster that marks no column lesser, so that where its cells ask for more than a box of 768 px has (a style that
  // gives every cell 9.5rem on one line stands for a long name, a long phone, a long status) its box scrolls sideways. It takes its lesser columns away instead, the hub first, and the name, the
  // status and the device stay.
  test('takes its lesser columns away, the hub first, rather than scroll sideways at 768 px, when its cells cannot wrap', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    const { watch } = await open(page, '/admin/riders');

    const table = page.getByRole('table', { name: 'Riders' });
    await expect(table).toBeVisible();
    await cannotWrap(page);
    // The lesser columns go, the most lesser first: the hub is the first to be taken away.
    await expect(table.getByRole('columnheader', { name: 'Hub' })).toHaveCount(0);
    await expect
      .poll(() =>
        page
          .locator('.ui-data-table__scroller')
          .evaluate((element) => element.scrollWidth - element.clientWidth),
      )
      .toBeLessThanOrEqual(0);
    const headers = await table.getByRole('columnheader').allTextContents();
    for (const kept of ['Rider / phone', 'Status', 'Device']) expect(headers).toContain(kept);
    expect(await overflowOf(page)).toBeLessThanOrEqual(0);
    expect(watch.problems).toEqual([]);
  });

  for (const size of [
    { width: 390, height: 844 },
    { width: 320, height: 640 },
  ]) {
    // Break caught: a fact the table shows and the card forgets, a card with no heading, or a table drawn where the room has none.
    test(`the roster is a card for each rider at ${String(size.width)} px, with every fact, a heading and the link, and no table`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const { api, watch } = await open(page, '/admin/riders');

      const cards = page.getByRole('list', { name: 'Riders' });
      await expect(cards).toBeVisible();
      await expect(page.getByRole('table', { name: 'Riders' })).toHaveCount(0);
      await expect(cards.getByRole('listitem')).toHaveCount(3);
      const card = cards.getByRole('listitem').filter({ hasText: 'Kwame Mensah' });
      await expect(card.getByRole('heading', { level: 2 })).toHaveText('Kwame Mensah');
      await expect(card.getByRole('link', { name: 'Kwame Mensah' })).toHaveAttribute(
        'href',
        `/admin/riders/${IDS.kwame}`,
      );
      for (const fact of ['Active', '+233201234567', 'Set', 'One active device', 'Accra Central']) {
        await expect(card).toContainText(fact);
      }
      expect(await overflowOf(page)).toBeLessThanOrEqual(0);
      expect(await page.content()).not.toContain(PLANTED);
      expect(api.unexpected).toEqual([]);
      expect(watch.problems).toEqual([]);
    });
  }

  test('the roster is paged with the token the server gave, and goes back', async ({ page }) => {
    const { api } = await open(page, '/admin/riders', { pageSize: 2 });
    await expect(page.getByText('Showing 2 riders. More follow on the next page.')).toBeVisible();

    await page.getByRole('button', { name: 'Next page' }).click();

    await expect(page.getByText(/Showing 1 rider on page 2\./)).toBeVisible();
    const tokens = api.calls
      .filter((call) => call.path === '/api/v1/ops/riders')
      .map((call) => new URL(`http://x${call.search}`).searchParams.get('page_token'));
    expect(tokens).toEqual([null, '2']);
    await page.getByRole('button', { name: 'Previous page' }).click();
    await expect(page.getByText('Showing 2 riders. More follow on the next page.')).toBeVisible();
  });

  // The rider is drawn by the record template: the name is the heading (in the heading face, wrapping: a long name never pushes the page sideways), the status is the header's and the
  // readiness is facts apart from it, and the devices are a table where the table's own box has room (40rem) and cards under that, never both.
  for (const [shown, size] of [
    ['a table', { width: 1280, height: 800 }],
    ['a table or cards, one of them', { width: 768, height: 1024 }],
    ['cards', { width: 390, height: 844 }],
    ['cards', { width: 320, height: 640 }],
  ] as const) {
    // Break caught: a name drawn as a code (monospaced, never broken), a fact the record forgets, devices drawn twice or not at all, or a page wider than a phone.
    test(`the rider is a record with a long name wrapped in its heading and its devices as ${shown}, at ${String(size.width)} px`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const { api, watch } = await open(page, `/admin/riders/${IDS.kwame}`, {
        riders: [rider({ full_name: LONG_NAME })],
      });

      const heading = page.getByRole('heading', { level: 1, name: LONG_NAME });
      await expect(heading).toBeVisible();
      await expect(heading.locator('.ui-code')).toHaveCount(0);
      await expect(page.getByText('This rider is active.')).toBeVisible();
      for (const [term, value] of [
        ['Phone', '+233201234567'],
        ['Hub', 'Accra Central'],
        ['PIN', 'Set'],
        ['Device', 'One active device'],
        ['Readiness', 'Ready to sign in.'],
      ] as const) {
        await expect(page.locator(`dt:text-is("${term}") + dd`)).toHaveText(value);
      }
      const table = page.getByRole('table', { name: 'Devices of the rider' });
      const cards = page.getByRole('list', { name: 'Devices of the rider' });
      if (shown === 'a table') {
        await expect(table).toBeVisible();
        await expect(cards).toHaveCount(0);
      } else if (shown === 'cards') {
        await expect(cards).toBeVisible();
        await expect(table).toHaveCount(0);
      } else {
        expect((await table.count()) + (await cards.count())).toBe(1);
      }
      expect(await overflowOf(page)).toBeLessThanOrEqual(0);
      expect(await wcagViolations(page)).toEqual([]);
      expect(await page.content()).not.toContain(PLANTED);
      expect(api.unexpected).toEqual([]);
      expect(watch.problems).toEqual([]);
    });
  }

  test('a rider of another hub and a rider that does not exist are pages of their own', async ({
    page,
  }) => {
    await open(page, `/admin/riders/${IDS.farAway}`, {
      riders: [rider({ id: IDS.farAway, full_name: 'Far Away', primary_hub_id: IDS.otherHub })],
    });
    await expect(page.getByText(/hub your account does not work in/)).toBeVisible();
    await page.goto('/admin/riders/00000000-0000-4000-8000-000000000000');
    await expect(page.getByRole('heading', { level: 1, name: 'Rider not found' })).toBeVisible();
  });
});

test.describe('times', () => {
  // Break caught: a time shown in the machine's zone: the same instant would read differently on every laptop that opens the page.
  test.describe('whatever the machine’s zone', () => {
    test.use({ timezoneId: 'Pacific/Auckland' });

    test('are shown in Accra, 24-hour, with no zone label', async ({ page }) => {
      await open(page, `/admin/riders/${IDS.kwame}`);

      const table = page.getByRole('table', { name: 'Devices of the rider' });
      await expect(table.getByText('20 Oct, 09:00')).toBeVisible();
      expect(await table.innerText()).not.toMatch(/GMT|UTC|AM|PM|NZ/);
    });
  });
});

test.describe('the enrolment code in a real browser', () => {
  // Break caught: a picture that is not the code that scans to the credential: what a camera sees is what the browser painted, not what the
  // component meant to draw.
  test('the painted picture decodes to the whole code', async ({ page }) => {
    await showFirstCode(page);

    expect(await decodePainted(page, qr(page))).toBe(CODES.first);
  });

  // Break caught (ops-portal.md section 7): the credential anywhere but the picture: the text, the markup, an attribute, the address, the
  // title, a field, a storage or a log. The code is bearer material that must be present to be drawn, and is on the page as modules alone.
  test('is in the picture and nowhere else: not in the text, the markup, the address, the title or any storage', async ({
    page,
  }) => {
    const { api, watch } = await open(page, REGISTER);
    await page.getByRole('button', { name: 'Show the QR code' }).click();
    await expect(qr(page)).toBeVisible();

    expect(await whereIsTheCode(page)).toEqual([]);
    expect(await storedAnything(page)).toEqual({
      local: 0,
      session: 0,
      cookie: '',
      databases: 0,
      caches: 0,
    });
    const region = page.getByRole('region', { name: 'Scan this code with the rider’s handset' });
    // The button that asked for the code has gone, so focus is on the region, where a screen reader reads from its heading.
    await expect(region).toBeFocused();
    await expect(region.locator('input, textarea, a, title, desc')).toHaveCount(0);
    await expect(region.getByRole('button')).toHaveText([
      'The rider has scanned it',
      'Make a new code',
    ]);
    // Not in a request after it was made either: the page asks for nothing with it.
    expect(api.calls.map((call) => `${call.path}${call.search}`).join('\n')).not.toMatch(
      /melarc-rider|Enrolment/,
    );
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a registration sent with a version or without a key, or with a body, which the contract does not take.
  test('is asked for once, under an Idempotency-Key, with no version and no body', async ({
    page,
  }) => {
    const api = await showFirstCode(page);

    const [call] = acts(api);
    expect(call?.path).toBe(`/api/v1/ops/riders/${IDS.esi}/device/register`);
    expect(call?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(call?.ifMatch).toBeUndefined();
    expect(call?.body).toBeUndefined();
    expect(acts(api)).toHaveLength(1);
  });

  // Break caught: a lost answer that is told as a refusal, or a retry that makes a second code instead of repeating the first.
  test('a lost connection leaves the outcome unknown, and trying again repeats the same attempt under the same key', async ({
    page,
  }) => {
    const { api } = await open(page, REGISTER, { dropNext: true });
    await page.getByRole('button', { name: 'Show the QR code' }).click();

    await expect(page.getByText(/We could not confirm whether the code was made/)).toBeVisible();
    await expect(qr(page)).toHaveCount(0);
    // The button that asked has gone, and the way out has the focus: not the top of the document, where a screen reader says nothing.
    await expect(page.getByRole('button', { name: 'Check the rider' })).toBeFocused();
    await page.getByRole('button', { name: 'Try again' }).click();

    await expect(qr(page)).toBeVisible();
    // And the code has it when it arrives, the button of the retry having gone in turn.
    await expect(
      page.getByRole('region', { name: 'Scan this code with the rider’s handset' }),
    ).toBeFocused();
    const keys = acts(api).map((call) => call.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(await decodePainted(page, qr(page))).toBe(CODES.first);
  });

  // Break caught: the earlier code left on the screen, with no news and no way out, when the answer to a new code is lost (the new code may have
  // been made and the earlier one ended). The engine judges what jsdom cannot: where the focus goes when the buttons of the code leave, and the key.
  test('a lost answer to a new code takes the earlier one off the screen, and trying again repeats the attempt under its key', async ({
    page,
  }) => {
    const api = await showFirstCode(page);
    api.world.dropNext = true;

    await page.getByRole('button', { name: 'Make a new code' }).click();

    await expect(page.getByText(/We could not confirm whether the code was made/)).toBeVisible();
    await expect(qr(page)).toHaveCount(0);
    await expect(page.getByText(/The earlier code is no longer shown/)).toBeVisible();
    expect(await whereIsTheCode(page)).toEqual([]);
    // The button that was clicked has gone: focus is on the page, not at the top of the document.
    expect(await focusPlace(page)).toBe('outside');
    await page.getByRole('button', { name: 'Try again' }).click();

    await expect(qr(page)).toBeVisible();
    await expect(qr(page)).toHaveCount(1);
    const keys = acts(api).map((call) => call.idempotencyKey);
    expect(keys).toHaveLength(3);
    expect(keys[2]).toBe(keys[1]);
    expect(keys[1]).not.toBe(keys[0]);
    expect(await decodePainted(page, qr(page))).toBe(CODES.second);
    expect(await whereIsTheCode(page)).toEqual([]);
  });

  // Break caught: the focus left at the top of the document when the control that had it goes with a request: the notice of the earlier code
  // keeps it for a new code asked for from the code, and the control for what comes next takes it when the new code is asked for from the lapsed
  // screen, whatever the answer is (found by an independent review: lost and refused answers left it on the document).
  for (const [how, answer, news, next] of [
    [
      'lost',
      { dropNext: true },
      /We could not confirm whether the code was made/,
      'Check the rider',
    ],
    [
      'refused',
      { refuseNext: { status: 400, code: 'VALIDATION_FAILED' } },
      /The code could not be made/,
      'Show the QR code',
    ],
    [
      'in conflict',
      { refuseNext: { status: 409, code: 'STATE_CONFLICT' } },
      /A first device cannot be registered for this rider/,
      'Reload the rider',
    ],
  ] as const) {
    test(`the focus stays on the notice of the earlier code when the answer to a new code is ${how}`, async ({
      page,
    }) => {
      const api = await showFirstCode(page);
      Object.assign(api.world, answer);

      await page.getByRole('button', { name: 'Make a new code' }).click();

      await expect(page.getByText(news)).toBeVisible();
      await expect(
        page.locator('.rider-notice', { hasText: 'The earlier code is no longer shown' }),
      ).toBeFocused();
    });

    test(`after the earlier code lapsed, the focus goes to ${next} when the answer to a new code is ${how}`, async ({
      page,
    }) => {
      await page.clock.install();
      const api = await showFirstCode(page);
      await page.clock.runFor(5 * 60 * 1000 + 2000);
      await expect(page.getByText(/The QR code is no longer displayed\./)).toBeVisible();
      Object.assign(api.world, answer);

      await page.getByRole('button', { name: 'Make a new code' }).click();

      await expect(page.getByText(news)).toBeVisible();
      await expect(page.getByRole('button', { name: next })).toBeFocused();
      await expect(qr(page)).toHaveCount(0);
    });
  }

  // Break caught: the picture staying on the screen once the rider has scanned it.
  test('is gone when the rider has scanned it, and the officer is back at the rider', async ({
    page,
  }) => {
    const api = await showFirstCode(page);
    api.finishEnrolment(IDS.esi);

    await page.getByRole('button', { name: 'The rider has scanned it' }).click();

    await expect(page).toHaveURL(`/admin/riders/${IDS.esi}`);
    await expect(page.getByText('Ready to sign in.')).toBeVisible();
    expect(await whereIsTheCode(page)).toEqual([]);
    await expect(qr(page)).toHaveCount(0);
  });

  // Break caught: a code outliving the lifetime the server gave it, or a lapsed code left on the screen.
  test('is gone when its time is up, and the officer is told, and can make a new one', async ({
    page,
  }) => {
    await page.clock.install();
    const api = await showFirstCode(page);

    await page.clock.runFor(5 * 60 * 1000 + 2000);

    await expect(page.getByText(/The QR code is no longer displayed\./)).toBeVisible();
    await expect(qr(page)).toHaveCount(0);
    expect(await whereIsTheCode(page)).toEqual([]);
    await page.getByRole('button', { name: 'Make a new code' }).click();
    await expect(qr(page)).toBeVisible();
    expect(acts(api)).toHaveLength(2);
    expect(await decodePainted(page, qr(page))).toBe(CODES.second);
  });

  // Break caught: the code still there when the officer has gone to another page and comes back with the back button.
  test('is gone on navigation, and does not return with the back button', async ({ page }) => {
    await showFirstCode(page);

    // The way back to the rider is the trail of the page's parents (the roster, then the rider by name).
    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Esi Owusu' })
      .click();
    await expect(page).toHaveURL(`/admin/riders/${IDS.esi}`);
    // The address changes before the page does: the router commits the new page a moment later. Going back in between is going back to a page
    // that never left, with its code still on it (a loaded runner did it, and the snapshot showed the register page and its code, with the link
    // that had been clicked still focused). The page has gone when its heading has.
    await expect(
      page.getByRole('heading', { level: 1, name: 'Register a first device' }),
    ).toHaveCount(0);
    expect(await whereIsTheCode(page)).toEqual([]);
    await page.goBack();

    await expect(
      page.getByRole('heading', { level: 1, name: 'Register a first device' }),
    ).toBeVisible();
    await expect(qr(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Show the QR code' })).toBeVisible();
  });

  // Break caught: the page, with the code on it, kept by the browser's back-forward cache and shown again.
  test('is gone when the document is left and restored by the browser’s history', async ({
    page,
  }) => {
    await showFirstCode(page);

    await page.goto('about:blank');
    await page.goBack();

    await expect(
      page.getByRole('heading', { level: 1, name: 'Register a first device' }),
    ).toBeVisible();
    await expect(qr(page)).toHaveCount(0);
    expect(await whereIsTheCode(page)).toEqual([]);
  });

  // Break caught: the code of a person whose session has ended being left on a page that is still open.
  test('is gone when the person signs out', async ({ page }) => {
    await showFirstCode(page);

    await signOutFromMenu(page);

    await expect(page).toHaveURL(/\/sign-in/);
    await expect(qr(page)).toHaveCount(0);
    expect(await whereIsTheCode(page)).toEqual([]);
  });

  // Break caught: a second code drawn beside the first, or the first left on the screen.
  test('is replaced, and not joined, by a new code', async ({ page }) => {
    const api = await showFirstCode(page);

    await page.getByRole('button', { name: 'Make a new code' }).click();

    await expect(async () => {
      expect(await decodePainted(page, qr(page))).toBe(CODES.second);
    }).toPass();
    await expect(qr(page)).toHaveCount(1);
    const keys = acts(api).map((call) => call.idempotencyKey);
    expect(keys[0]).not.toBe(keys[1]);
    expect(await whereIsTheCode(page)).toEqual([]);
  });

  // Break caught (ops-portal.md section 7): "A rider who already has an ACTIVE device is STATE_CONFLICT, explained and pointed at re-registration".
  test('is not offered to a rider who already has a device, and the replacement is pointed at', async ({
    page,
  }) => {
    const { api } = await open(page, `/admin/riders/${IDS.kwame}/device/register`);

    await expect(
      page.getByText(/This rider already has a device, or has had one revoked/),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show the QR code' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Replace the device instead.' })).toHaveAttribute(
      'href',
      DEVICE,
    );
    expect(acts(api)).toHaveLength(0);
  });

  test('a refusal of the registration is explained and shows no code', async ({ page }) => {
    const { api } = await open(page, REGISTER, {
      refuseNext: { status: 409, code: 'STATE_CONFLICT' },
    });

    await page.getByRole('button', { name: 'Show the QR code' }).click();

    await expect(
      page.getByText(/A first device cannot be registered for this rider/),
    ).toBeVisible();
    await expect(qr(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Reload the rider' })).toBeFocused();
    expect(acts(api)).toHaveLength(1);
  });
});

test.describe('reporting a lost or stolen device', () => {
  // Break caught: a modal that leaves the page behind it reachable, that lets Tab out, or that loses the person's place when it closes.
  test('the dialog keeps Tab inside it and gives focus back to the button that opened it', async ({
    page,
  }) => {
    await open(page, DEVICE);
    const revoke = page.getByRole('button', { name: 'Revoke the device' });
    // Opened with the keyboard, as a keyboard user does: Safari's engine does not focus a button that is clicked, so a click leaves nothing to give back.
    await revoke.focus();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('alertdialog', { name: 'Revoke this device?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    for (let step = 0; step < 8; step += 1) {
      await page.keyboard.press('Tab');
      expect(await focusPlace(page), `Tab ${String(step + 1)}`).not.toBe('outside');
    }
    // The report of a loss asks for a reason and nothing else: no note field.
    await expect(dialog.getByRole('textbox')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(revoke).toBeFocused();
  });

  // Break caught: the report of a loss made slower by a version, a verification or a key it does not take.
  test('sends the reason alone, with no version and no key, and says the device is revoked', async ({
    page,
  }) => {
    const { api, watch } = await open(page, DEVICE);
    await page.getByRole('button', { name: 'Revoke the device' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Revoke this device?' });
    await dialog.getByRole('combobox', { name: 'Reason (required)' }).selectOption('DEVICE_LOST');
    await dialog.getByRole('button', { name: 'Revoke the device' }).click();

    await expect(
      page.getByText('The device is revoked and the rider’s session has ended.'),
    ).toBeVisible();
    await expect(page.getByText('This rider has no active device to revoke.')).toBeVisible();
    const [call] = acts(api);
    expect(call?.path).toBe(`/api/v1/ops/riders/${IDS.kwame}/device/revoke`);
    expect(call?.ifMatch).toBeUndefined();
    expect(call?.idempotencyKey).toBeUndefined();
    expect(call?.body).toEqual({ reason_code: 'DEVICE_LOST' });
    expect(
      api.calls.some(
        (each) =>
          each.path === '/api/v1/reason-definitions' &&
          each.search.includes('operation=revokeRiderDevice'),
      ),
    ).toBe(true);
    expect(api.unexpected).toEqual([]);
    // Chromium reports a stubbed 204 as an aborted request although the page received it (checked with a bare route and a fetch): that one
    // line is the stand-in's, and every other problem still fails the test.
    expect(
      watch.problems.filter((problem) => !problem.endsWith('/device/revoke (net::ERR_ABORTED)')),
    ).toEqual([]);
  });

  test('a lost answer keeps the dialog, says the outcome is not known, and trying again repeats the revoke', async ({
    page,
  }) => {
    const { api } = await open(page, DEVICE, { dropNext: true });
    await page.getByRole('button', { name: 'Revoke the device' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Revoke this device?' });
    await dialog.getByRole('combobox', { name: 'Reason (required)' }).selectOption('DEVICE_LOST');
    await dialog.getByRole('button', { name: 'Revoke the device' }).click();

    await expect(dialog.getByText(/could not confirm whether this was done/i)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Check the record' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Try again' }).click();

    await expect(
      page.getByText('The device is revoked and the rider’s session has ended.'),
    ).toBeVisible();
    expect(acts(api)).toHaveLength(2);
  });
});

test.describe('replacing the handset', () => {
  async function fillReplacement(page: Page, note: string): Promise<void> {
    await page
      .getByRole('combobox', { name: 'Reason (required)' })
      .selectOption('HANDSET_REPLACED');
    await page
      .getByRole('textbox', { name: 'How you verified the rider in person (required)' })
      .fill(note);
  }

  // Break caught: a replacement sent without the version read, with a key it does not take, with the note untrimmed, or a code that is not the one made.
  test('sends the reason and the trimmed note with the version read, no key, and draws the code made', async ({
    page,
  }) => {
    const { api, watch } = await open(page, DEVICE);
    await fillReplacement(page, '  Checked the rider’s Ghana card in person.  ');

    await page.getByRole('button', { name: 'Show the QR code' }).click();

    await expect(qr(page)).toBeVisible();
    expect(await decodePainted(page, qr(page))).toBe(CODES.replacement);
    const [call] = acts(api);
    expect(call?.path).toBe(`/api/v1/ops/riders/${IDS.kwame}/device/reregister`);
    expect(call?.ifMatch).toBe('"v1"');
    expect(call?.idempotencyKey).toBeUndefined();
    expect(call?.body).toEqual({
      reason_code: 'HANDSET_REPLACED',
      verification_note: 'Checked the rider’s Ghana card in person.',
    });
    expect(await whereIsTheCode(page)).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a verification left out, or one that is not on one line, sent to the server to be refused.
  test('asks for both, refuses a note of more than one line, and sends nothing until it is right', async ({
    page,
  }) => {
    const { api } = await open(page, DEVICE);
    await page.getByRole('button', { name: 'Show the QR code' }).click();

    await expect(page.getByText('Choose a reason.')).toBeVisible();
    await expect(
      page.getByText('Say how you verified the rider’s identity in person.'),
    ).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Reason (required)' })).toBeFocused();
    expect(acts(api)).toHaveLength(0);

    const note = page.getByRole('textbox', {
      name: 'How you verified the rider in person (required)',
    });
    await page
      .getByRole('combobox', { name: 'Reason (required)' })
      .selectOption('HANDSET_REPLACED');
    await note.focus();
    await page.keyboard.type('Checked the card.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('And the face.');
    await expect(note).toHaveValue('Checked the card.\nAnd the face.');
    await page.getByRole('button', { name: 'Show the QR code' }).click();

    await expect(
      page.getByText('The note must be one line. Remove the line breaks.'),
    ).toBeVisible();
    await expect(note).toBeFocused();
    expect(acts(api)).toHaveLength(0);
  });

  // Break caught: a record that moved under the officer's hand being overwritten, or the way on being anything but reading it again.
  test('a rider who changed is a conflict that is explained, and the next code is asked for with the new version', async ({
    page,
  }) => {
    const { api } = await open(page, DEVICE);
    await fillReplacement(page, 'Checked the rider’s Ghana card in person.');
    const row = api.world.riders.find((candidate) => candidate.id === IDS.kwame);
    if (row === undefined) throw new Error('The stand-in has no Kwame');
    row.version += 1;

    await page.getByRole('button', { name: 'Show the QR code' }).click();

    await expect(
      page.getByText(/A replacement cannot be registered for this rider as it stands/),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Reload the rider' }).click();

    // Break caught (found by this test in Chromium; jsdom does not run the browser's action for a click): React gave the next branch the very
    // button the click was on, and changed its type to "submit" before the browser acted on the click, so that reading the rider again asked
    // for a code nobody had asked for. The click reads the rider and does nothing else.
    const asking = page.getByRole('button', { name: 'Show the QR code' });
    await expect(asking).toBeVisible();
    await expect
      .poll(
        () =>
          api.calls.filter((call) => call.method === 'GET' && call.path.endsWith(IDS.kwame)).length,
      )
      .toBe(2);
    expect(acts(api)).toHaveLength(1);

    await asking.click();

    await expect(qr(page)).toBeVisible();
    expect(acts(api).map((call) => call.ifMatch)).toEqual(['"v1"', '"v2"']);
  });

  test('a lost answer offers only a look at the rider, and says a new code ends the old', async ({
    page,
  }) => {
    const { api } = await open(page, DEVICE, { dropNext: true });
    await fillReplacement(page, 'Checked the rider’s Ghana card in person.');

    await page.getByRole('button', { name: 'Show the QR code' }).click();

    await expect(page.getByText(/a new code ends any earlier one/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Check the rider' }).click();
    await page.getByRole('button', { name: 'Show the QR code' }).click();
    await expect(qr(page)).toBeVisible();
    expect(acts(api)).toHaveLength(2);
  });

  // Break caught: the earlier code left on the screen, with no news and no way out, when the answer to a new replacement code is lost; and a retry
  // offered for an act that takes no key.
  test('a lost answer to a new replacement code takes the earlier one off the screen and offers only a look at the rider', async ({
    page,
  }) => {
    const { api } = await open(page, DEVICE);
    await fillReplacement(page, 'Checked the rider’s Ghana card in person.');
    await page.getByRole('button', { name: 'Show the QR code' }).click();
    await expect(qr(page)).toBeVisible();
    api.world.dropNext = true;

    await page.getByRole('button', { name: 'Make a new code' }).click();

    await expect(page.getByText(/a new code ends any earlier one/)).toBeVisible();
    await expect(qr(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Check the rider' })).toBeFocused();
    expect(await whereIsTheCode(page)).toEqual([]);
    expect(acts(api)).toHaveLength(2);

    await page.getByRole('button', { name: 'Check the rider' }).click();
    await page.getByRole('button', { name: 'Show the QR code' }).click();

    await expect(qr(page)).toBeVisible();
    expect(acts(api)).toHaveLength(3);
    expect(await whereIsTheCode(page)).toEqual([]);
  });

  test('the replacement is not offered to a session without its key, which is told in words', async ({
    page,
  }) => {
    await open(page, DEVICE, {
      permissions: ['dispatch.read', 'staff.device.revoke', 'settings.reason.read'],
    });

    // What the account cannot do, in plain words (PRODUCT_DESIGN_DIRECTION section 6.5): never the permission key.
    await expect(
      page.getByText(
        'Your account can’t register a replacement handset. Ask an administrator for access.',
      ),
    ).toBeVisible();
    await expect(page.locator('body')).not.toContainText('staff.device.reregister');
    await expect(page.getByRole('textbox', { name: /How you verified/ })).toHaveCount(0);
  });

  // Break caught (Stage 4.9): the verification note an officer has typed lost to a stray click on a menu entry, without a word. The page asks first and the safe answer, to stay, has the
  // focus; what was typed is still there after it, and the other answer goes where the click was going.
  test('a typed verification note survives a stray click on a menu entry: staying keeps it, and leaving goes', async ({
    page,
  }) => {
    const { api } = await open(page, DEVICE);
    await fillReplacement(page, 'Checked the rider’s Ghana card in person.');
    const note = page.getByRole('textbox', {
      name: 'How you verified the rider in person (required)',
    });
    const entry = page
      .getByRole('navigation', { name: 'Primary' })
      .getByRole('link', { name: 'Riders' });

    await entry.click();

    const question = page.getByRole('alertdialog', { name: 'Leave this page?' });
    await expect(question).toBeVisible();
    await expect(question.getByRole('button', { name: 'Stay here' })).toBeFocused();
    await question.getByRole('button', { name: 'Stay here' }).click();
    await expect(question).toHaveCount(0);
    await expect(page).toHaveURL(DEVICE);
    await expect(note).toHaveValue('Checked the rider’s Ghana card in person.');
    await expect(page.getByRole('combobox', { name: 'Reason (required)' })).toHaveValue(
      'HANDSET_REPLACED',
    );
    expect(acts(api)).toHaveLength(0);

    await entry.click();
    await page
      .getByRole('alertdialog', { name: 'Leave this page?' })
      .getByRole('button', { name: 'Leave the page' })
      .click();
    await expect(page).toHaveURL('/admin/riders');
  });
});

test.describe('a credential has nowhere to go', () => {
  // Break caught (ops-portal.md section 7): a PIN hash, a key or an attestation a server should never send, drawn on any rider screen.
  test('no screen shows what the answers carry that they should not', async ({ page }) => {
    const { api } = await open(page, '/admin/riders');
    for (const path of [
      '/admin/riders',
      `/admin/riders/${IDS.kwame}`,
      DEVICE,
      REGISTER,
      `/admin/riders/${IDS.esi}`,
    ]) {
      await page.goto(path);
      await page.getByRole('heading', { level: 1 }).waitFor();
      expect(await page.content(), path).not.toContain(PLANTED);
      expect(await page.evaluate(() => document.body.innerText), path).not.toContain(PLANTED);
    }
    expect(api.unexpected).toEqual([]);
  });
});

/** Every screen and state the rider screens have, reached the way a person reaches them. */
const STATES: { name: string; reach: (page: Page) => Promise<void>; setup?: Partial<World> }[] = [
  {
    name: 'the roster',
    reach: async (page) => {
      await open(page, '/admin/riders');
      // A rider is a row of a table where the table has room and a card where it has not: the rider's link is in both.
      await expect(page.getByRole('link', { name: 'Kwame Mensah' })).toBeVisible();
    },
  },
  {
    name: 'a roster that a filter empties',
    reach: async (page) => {
      await open(page, '/admin/riders?status=OFFBOARDED');
      await expect(page.getByRole('heading', { name: 'No riders match' })).toBeVisible();
    },
  },
  {
    name: 'an empty roster',
    reach: async (page) => {
      await open(page, '/admin/riders', { riders: [] });
      await expect(page.getByRole('heading', { name: 'No riders yet' })).toBeVisible();
    },
  },
  {
    name: 'a rider who is ready',
    reach: async (page) => {
      await open(page, `/admin/riders/${IDS.kwame}`);
      await expect(page.getByText('Ready to sign in.')).toBeVisible();
    },
  },
  {
    name: 'a rider who has no device',
    reach: async (page) => {
      await open(page, `/admin/riders/${IDS.esi}`);
      await expect(page.getByRole('link', { name: 'Register the first device' })).toBeVisible();
    },
  },
  {
    name: 'a rider whose access ended',
    reach: async (page) => {
      await open(page, `/admin/riders/${IDS.ama}`);
      await expect(page.getByText('This rider is suspended and cannot sign in.')).toBeVisible();
    },
  },
  {
    name: 'a rider that is not there',
    reach: async (page) => {
      await open(page, '/admin/riders/00000000-0000-4000-8000-000000000000');
      await expect(page.getByRole('heading', { level: 1, name: 'Rider not found' })).toBeVisible();
    },
  },
  {
    name: 'the first binding before a code is asked for',
    reach: async (page) => {
      await open(page, REGISTER);
      await expect(page.getByRole('button', { name: 'Show the QR code' })).toBeVisible();
    },
  },
  {
    name: 'the first binding with the code showing',
    reach: async (page) => {
      await showFirstCode(page);
    },
  },
  {
    name: 'the first binding refused',
    reach: async (page) => {
      await open(page, REGISTER, { refuseNext: { status: 409, code: 'STATE_CONFLICT' } });
      await page.getByRole('button', { name: 'Show the QR code' }).click();
      await expect(page.getByRole('button', { name: 'Reload the rider' })).toBeVisible();
    },
  },
  {
    name: 'the first binding after the answer to a new code was lost',
    reach: async (page) => {
      const api = await showFirstCode(page);
      api.world.dropNext = true;
      await page.getByRole('button', { name: 'Make a new code' }).click();
      await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
      await expect(page.getByText(/The earlier code is no longer shown/)).toBeVisible();
    },
  },
  {
    name: 'the device page',
    reach: async (page) => {
      await open(page, DEVICE);
      await expect(page.getByRole('button', { name: 'Revoke the device' })).toBeVisible();
    },
  },
  {
    name: 'the replacement form with problems',
    reach: async (page) => {
      await open(page, DEVICE);
      await page.getByRole('button', { name: 'Show the QR code' }).click();
      await expect(page.getByText('Choose a reason.')).toBeVisible();
    },
  },
  {
    name: 'the replacement with the code showing',
    reach: async (page) => {
      await open(page, DEVICE);
      await page
        .getByRole('combobox', { name: 'Reason (required)' })
        .selectOption('HANDSET_REPLACED');
      await page
        .getByRole('textbox', { name: 'How you verified the rider in person (required)' })
        .fill('Checked the rider’s Ghana card in person.');
      await page.getByRole('button', { name: 'Show the QR code' }).click();
      await expect(qr(page)).toBeVisible();
    },
  },
  {
    name: 'the replacement after the answer to a new code was lost',
    reach: async (page) => {
      const { api } = await open(page, DEVICE);
      await page
        .getByRole('combobox', { name: 'Reason (required)' })
        .selectOption('HANDSET_REPLACED');
      await page
        .getByRole('textbox', { name: 'How you verified the rider in person (required)' })
        .fill('Checked the rider’s Ghana card in person.');
      await page.getByRole('button', { name: 'Show the QR code' }).click();
      await expect(qr(page)).toBeVisible();
      api.world.dropNext = true;
      await page.getByRole('button', { name: 'Make a new code' }).click();
      await expect(page.getByRole('button', { name: 'Check the rider' })).toBeVisible();
      await expect(page.getByText(/The earlier code is no longer shown/)).toBeVisible();
    },
  },
  {
    name: 'the report of a loss with its dialog open',
    reach: async (page) => {
      await open(page, DEVICE);
      await page.getByRole('button', { name: 'Revoke the device' }).click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('combobox', { name: 'Reason (required)' })).toBeVisible();
    },
  },
  // A rider's standing (SLICE-009, Milestone B): the *Standing* panel in each of its states, and each dialog, one scan for each at each width (one scan per test).
  {
    name: 'the Standing panel of a rider who is active, with its acts',
    reach: async (page) => {
      await open(page, KWAME, { permissions: SENIOR_OPS });
      await expect(
        standingPanel(page).getByRole('button', { name: 'Suspend rider' }),
      ).toBeVisible();
    },
  },
  {
    name: 'the Standing panel of a rider who is suspended, with its grounds',
    reach: async (page) => {
      await open(page, AMA, { permissions: SENIOR_OPS });
      await expect(
        standingPanel(page).getByText('Policy or conduct violation', { exact: true }),
      ).toBeVisible();
      await expect(
        standingPanel(page).getByRole('button', { name: 'Reactivate rider' }),
      ).toBeVisible();
    },
  },
  {
    name: 'the Standing panel of a rider who holds a run in progress',
    reach: async (page) => {
      await open(page, KWAME, { permissions: SENIOR_OPS, riders: [rider({ holdsRun: true })] });
      await expect(standingPanel(page).getByText(/has a pickup run in progress/)).toBeVisible();
      await expect(
        standingPanel(page).getByRole('link', { name: 'Open the run of Sat 5 Dec 2026' }),
      ).toBeVisible();
    },
  },
  {
    name: 'the Standing panel of a rider who has left, with no act',
    reach: async (page) => {
      await open(page, KWAME, {
        permissions: SENIOR_OPS,
        riders: [rider({ status: 'OFFBOARDED', has_active_device: false })],
        devices: { [IDS.kwame]: [device({ status: 'REVOKED' })] },
      });
      await expect(standingPanel(page).getByText('Offboarded', { exact: true })).toBeVisible();
      await expect(standingPanel(page).getByRole('button')).toHaveCount(0);
    },
  },
  {
    name: 'the availability dialog',
    reach: async (page) => {
      await open(page, KWAME, { permissions: OPS_STAFF });
      await standingPanel(page).getByRole('button', { name: 'Set availability' }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Set Kwame Mensah’s availability?' });
      await expect(dialog.getByRole('radio', { name: 'Inactive' })).toBeVisible();
    },
  },
  {
    name: 'the suspension dialog with its fields marked',
    reach: async (page) => {
      await open(page, KWAME, { permissions: SENIOR_OPS });
      await standingPanel(page).getByRole('button', { name: 'Suspend rider' }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Suspend Kwame Mensah?' });
      await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();
      await expect(dialog.getByText('Choose the grounds of the suspension.')).toBeVisible();
      await expect(dialog.getByText('Say why this rider is suspended.')).toBeVisible();
    },
  },
  {
    name: 'the offboarding dialog',
    reach: async (page) => {
      await open(page, KWAME, { permissions: SENIOR_OPS });
      await standingPanel(page).getByRole('button', { name: 'Offboard rider' }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Offboard Kwame Mensah?' });
      await expect(dialog.getByText(/Offboarding cannot be undone/)).toBeVisible();
    },
  },
  {
    name: 'a rider that changed, with the banner and its Reload',
    reach: async (page) => {
      const { api } = await open(page, KWAME, { permissions: SENIOR_OPS });
      await expect(
        standingPanel(page).getByRole('button', { name: 'Suspend rider' }),
      ).toBeVisible();
      // Another officer changed the rider after this one read it.
      const found = api.world.riders.find((each) => each.id === IDS.kwame);
      if (found === undefined) throw new Error('The stand-in has no Kwame');
      found.version += 1;
      await standingPanel(page).getByRole('button', { name: 'Suspend rider' }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Suspend Kwame Mensah?' });
      await dialog.getByRole('combobox', { name: /Grounds/ }).selectOption('SAFETY_VIOLATION');
      await dialog.getByRole('textbox', { name: /Reason/ }).fill('No helmet');
      await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();
      await expect(dialog.getByText(CHANGED)).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(page.getByText(CHANGED)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeVisible();
    },
  },
];

test.describe('every screen and state, at the verified widths', () => {
  for (const { width, height } of VIEWPORTS) {
    for (const state of STATES) {
      // Break caught: a state that clips, scrolls sideways, fails contrast with layout, has an unlabelled control, or loses the shell.
      test(`${state.name} has no WCAG 2.2 A or AA violation and no sideways scrolling at ${String(width)} px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height });
        await state.reach(page);

        expect(await wcagViolations(page)).toEqual([]);
        expect(await overflowOf(page)).toBeLessThanOrEqual(0);
        await expectNoTableScrollsSideways(page);
        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
        await expectShellAround(page, width);
      });
    }
  }
});

test.describe('a control that an answer enables while the scan runs', () => {
  // Break caught: the scan reading the replacement form's button in the middle of the fade that begins when the list of reasons arrives. The button is disabled until then, its label turns white
  // at once and its fill takes a moment to leave the disabled grey, and a scan that reached it in that moment reported white on grey (two hosted runs of 18 November 2026, at 1280px, in about twenty).
  // The probe holds the answer back, slows the fade to 3 s so that the middle of it lasts through the scan, and lets the answer go 60 ms into the scan, after the scan has looked for movement and
  // before axe has read the button. Without the rule of the scan (`withoutTransitions`, support/page.ts) it fails every time, at every delay from 20 to 400 ms.
  test('the device page is judged by the colours its button settles on', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    watchPage(page);
    await stubRiderApi(page, world({}));
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/v1/reason-definitions*', async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto(DEVICE);
    await expect(page.getByRole('button', { name: 'Revoke the device' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show the QR code' })).toBeDisabled();
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--motion-fast', '3s');
    });
    setTimeout(release, 60);

    expect(await wcagViolations(page)).toEqual([]);
    await expect(page.getByRole('button', { name: 'Show the QR code' })).toBeEnabled();
  });
});

test.describe('the keyboard', () => {
  // Break caught: a control a keyboard cannot reach, or a page whose Tab order the officer cannot predict.
  test('reaches every control of the device page by Tab, in the order of the page', async ({
    page,
  }) => {
    await open(page, DEVICE);
    await page.getByRole('heading', { level: 1, name: 'Revoke or replace a device' }).waitFor();
    await page.getByRole('textbox', { name: /How you verified/ }).waitFor();

    const names = await reachableNames(page, false);

    expect(names).toEqual(
      expect.arrayContaining([
        'Revoke the device',
        'Reason (required)',
        'How you verified the rider in person (required)',
        'Show the QR code',
      ]),
    );
    expect(names.indexOf('Revoke the device')).toBeLessThan(names.indexOf('Show the QR code'));
  });
});

/*
 * Rider onboarding (SLICE-009, S9.9): New rider, the roster's awaiting-approval view and the decision on the record, against the stand-in's creation and decision. The words were approved on 6 December 2026
 * (D-09-17); the labels here are the screens' own, so that a change of a word is a change of this file too.
 */
test.describe('rider onboarding', () => {
  const NEW = '/admin/riders/new';
  const YAW = `/admin/riders/${IDS.yaw}`;
  const decisions = (api: RiderApi) => acts(api).filter((call) => call.path.endsWith('/approve'));
  const creations = (api: RiderApi) =>
    acts(api).filter((call) => call.path === '/api/v1/ops/riders');

  async function fillNewRider(page: Page, name: string, phone: string): Promise<void> {
    await page.getByRole('textbox', { name: /Full name/ }).fill(name);
    await page.getByRole('textbox', { name: /Phone/ }).fill(phone);
  }

  // Break caught (AC-RIDER-01, AC-RIDER-02): a rider made with a PIN, a handset, a status or an approver, made without a key, or told as able to work.
  test('New rider is reached from the roster, asks for a name, a phone and a hub, reviews, and makes one rider waiting for approval', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/admin/riders', { permissions: MAKER });

    await page.getByRole('link', { name: 'New rider' }).click();
    await expect(page).toHaveURL(NEW);
    await focusedIs(page, 'New rider');
    await expect(page.getByLabel(/PIN|handset|status|approver/i)).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: /Hub/ })).toHaveValue(IDS.hub);

    await fillNewRider(page, 'Abena Sarpong', '+233 20 999 1111');
    await page.getByRole('button', { name: 'Review' }).click();
    await expect(
      page.getByRole('heading', { name: 'Check before you add the rider' }),
    ).toBeVisible();
    await expect(
      page.getByText(/cannot sign in, cannot be bound to a handset and cannot be given a run/),
    ).toBeVisible();
    await expect(
      page.getByText(/A different approver is needed, unless you are a Platform Admin/),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Add the rider' }).click();

    await expect(
      page.getByText('Abena Sarpong was added and is waiting for approval.'),
    ).toBeVisible();
    const [made] = creations(api);
    expect(made?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(made?.ifMatch).toBeUndefined();
    expect(made?.body).toEqual({
      full_name: 'Abena Sarpong',
      phone: '+233209991111',
      primary_hub_id: IDS.hub,
    });
    // The form is cleared, so that a second press cannot make a second rider.
    await expect(page.getByRole('textbox', { name: /Full name/ })).toHaveValue('');

    await page.getByRole('button', { name: 'Open' }).click();
    await focusedIs(page, 'Abena Sarpong');
    await expect(page.getByText('Awaiting approval').first()).toBeVisible();
    expect(await page.content()).not.toContain(PLANTED);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (AC-RIDER-09): a phone already held told by whom, or anywhere but at the phone.
  test('a phone already in use is told at the phone, and no more', async ({ page }) => {
    const { api } = await open(page, NEW, { permissions: MAKER });

    await fillNewRider(page, 'Kofi Asante', '+233 20 123 4567');
    await page.getByRole('button', { name: 'Review' }).click();
    await page.getByRole('button', { name: 'Add the rider' }).click();

    const phone = page.getByRole('textbox', { name: /Phone/ });
    await expect(phone).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('That number is already in use.')).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText('Kwame Mensah');
    await expect(phone).toHaveValue('+233 20 123 4567');
    expect(api.unexpected).toEqual([]);
  });

  // Break caught (AC-RIDER-11): a lost answer sent again as a new request, which would make a second rider.
  test('a lost answer is sent again under the same key, and one rider is made', async ({
    page,
  }) => {
    const { api } = await open(page, NEW, { permissions: MAKER, dropNext: true });

    await fillNewRider(page, 'Abena Sarpong', '+233 20 999 1111');
    await page.getByRole('button', { name: 'Review' }).click();
    await page.getByRole('button', { name: 'Add the rider' }).click();
    await expect(page.getByText(/it is not known whether the rider was added/)).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Look at the riders awaiting approval' }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Try again' }).click();

    await expect(
      page.getByText('Abena Sarpong was added and is waiting for approval.'),
    ).toBeVisible();
    const [first, second] = creations(api);
    expect(second?.idempotencyKey).toBe(first?.idempotencyKey);
    expect(api.world.riders.filter((held) => held.full_name === 'Abena Sarpong')).toHaveLength(1);
  });

  // Break caught (AC-RIDER-12): the awaiting-approval view as anything but the status filter, a count drawn that the read does not state, or an officer named on the roster.
  test('the awaiting-approval view is the status filter, in the address, with no count and no officer', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/admin/riders', {
      permissions: APPROVER,
      riders: [rider(), waiting()],
    });

    await page.getByRole('tab', { name: 'Awaiting approval' }).click();
    await expect(page).toHaveURL('/admin/riders?status=PENDING_APPROVAL');
    const table = page.getByRole('table', { name: 'Riders' });
    await expect(table.getByRole('row')).toHaveCount(2);
    await expect(table.getByRole('row', { name: /Yaw Darko/ })).toContainText('Awaiting approval');
    await expect(page.getByRole('tab', { name: 'Awaiting approval' })).toHaveText(
      'Awaiting approval',
    );
    await expect(page.getByRole('main')).not.toContainText('Ama Owusu');
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  test('no rider waiting is said as a success, apart from a search that finds nothing', async ({
    page,
  }) => {
    await open(page, '/admin/riders?status=PENDING_APPROVAL', { permissions: APPROVER });
    await expect(
      page.getByRole('heading', { name: 'No rider is waiting for approval' }),
    ).toBeVisible();

    await page.goto('/admin/riders?status=PENDING_APPROVAL&q=nobody');
    await expect(page.getByRole('heading', { name: 'No riders match' })).toBeVisible();
  });

  // Break caught (AC-RIDER-06): an approval sent with a key or without the version read, or told as the rider being able to sign in.
  test('an approver sees the application and approves on the version read, and the rider is active with no handset', async ({
    page,
  }) => {
    const { api, watch } = await open(page, YAW, {
      permissions: APPROVER,
      riders: [rider(), waiting()],
    });

    const application = page.getByRole('region', { name: 'Application' });
    await expect(application).toContainText('Made by');
    await expect(application).toContainText('Ama Owusu · 1 Dec, 09:00');
    await expect(application).toContainText('Decided by');
    await expect(application).toContainText('Not decided yet');

    await page.getByRole('button', { name: 'Approve rider' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Approve Yaw Darko?' });
    await expect(dialog).toContainText('Nothing is issued: no PIN, no handset and no sign-in.');
    await dialog.getByRole('button', { name: 'Approve' }).click();

    await expect(
      page.getByText(
        'Yaw Darko is approved and active. They have no handset yet: register the first device to bind one.',
      ),
    ).toBeVisible();
    const [decision] = decisions(api);
    expect(decision?.ifMatch).toBe('"v1"');
    expect(decision?.idempotencyKey).toBeUndefined();
    expect(decision?.body).toEqual({ approved: true });
    await expect(page.getByRole('link', { name: 'Register the first device' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Decision' })).toHaveCount(0);
    await expect(application).toContainText('Decided by');
    expect(await page.content()).not.toContain(PLANTED);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (AC-RIDER-07): a rejection with no reason, a reason shown as its code, or a rejection that reads as an approval.
  test('a rejection takes a reason of the catalogue and a note, says it is final, and shows the reason in words', async ({
    page,
  }) => {
    const { api } = await open(page, YAW, { permissions: APPROVER, riders: [waiting()] });

    const panel = page.getByRole('region', { name: 'Decision' });
    await panel.getByRole('radio', { name: /Reject/ }).check();
    await panel
      .getByRole('combobox', { name: /Reason/ })
      .selectOption({ label: 'Rider details require correction' });
    await panel.getByRole('textbox', { name: /Note/ }).fill('Surname spelt wrong');
    await panel.getByRole('button', { name: 'Review the decision' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Reject Yaw Darko?' });
    await expect(dialog).toContainText('The rejection is final');
    await expect(dialog).toContainText('Reason: Rider details require correction');
    await dialog.getByRole('button', { name: 'Reject' }).click();

    await expect(page.getByText('Yaw Darko is rejected.')).toBeVisible();
    expect(decisions(api)[0]?.body).toEqual({
      approved: false,
      reason_code: 'RIDER_DETAILS_INCORRECT',
      note: 'Surname spelt wrong',
    });
    const application = page.getByRole('region', { name: 'Application' });
    await expect(application).toContainText('Decided by');
    await expect(application).toContainText('Rider details require correction');
    await expect(page.getByRole('main')).not.toContainText('RIDER_DETAILS_INCORRECT');
    await expect(page.getByRole('main')).not.toContainText(/Approved by|Rejected by/);
  });

  // Break caught (surfaces/ops-portal.md, `stale/conflict`): a decision kept after the rider moved, or the words typed lost with it.
  test('a rider that changed is told with Reload, the choice is cleared and the note is kept', async ({
    page,
  }) => {
    const { api } = await open(page, YAW, {
      permissions: APPROVER,
      riders: [waiting()],
      refuseNext: { status: 409, code: 'STATE_CONFLICT' },
    });

    const panel = page.getByRole('region', { name: 'Decision' });
    await panel.getByRole('radio', { name: /Approve/ }).check();
    await panel.getByRole('textbox', { name: /Note/ }).fill('Seen in person');
    await panel.getByRole('button', { name: 'Review the decision' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Approve Yaw Darko?' });
    await dialog.getByRole('button', { name: 'Approve' }).click();
    await expect(dialog).toContainText('This rider changed');
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    await expect(page.getByText(/^This rider changed after you opened it/)).toBeVisible();
    await expect(panel.getByRole('radio', { name: /Approve/ })).not.toBeChecked();
    await expect(panel.getByRole('textbox', { name: /Note/ })).toHaveValue('Seen in person');
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(page.getByText(/^This rider changed after you opened it/)).toHaveCount(0);
    expect(decisions(api)).toHaveLength(1);
  });

  // Break caught (AC-RIDER-12): an officer named to a reader who holds no approve key, or a decision offered to one.
  test('a reader without the approve key sees the status and no officer, and is offered no decision', async ({
    page,
  }) => {
    await open(page, YAW, { permissions: ['dispatch.read'], riders: [waiting()] });

    await expect(page.getByRole('heading', { level: 1, name: 'Yaw Darko' })).toBeVisible();
    await expect(page.getByText('Awaiting approval').first()).toBeVisible();
    await expect(page.getByRole('region', { name: 'Application' })).toHaveCount(0);
    await expect(page.getByRole('main')).not.toContainText('Ama Owusu');
    await expect(page.getByRole('button', { name: 'Approve rider' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Decision' })).toHaveCount(0);
    await expect(page.getByRole('main')).not.toContainText('staff.identity.approve');
  });

  for (const size of VIEWPORTS) {
    // Break caught: a screen of onboarding that fails WCAG 2.2 or scrolls sideways at a verified width.
    test(`the three screens of onboarding pass axe at ${String(size.width)} px`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      const { api } = await open(page, NEW, {
        permissions: [...MAKER, ...APPROVER],
        riders: [rider(), waiting()],
      });
      await page.getByRole('textbox', { name: /Full name/ }).waitFor();
      expect(await wcagViolations(page)).toEqual([]);
      expect(await overflowOf(page)).toBeLessThanOrEqual(0);

      await page.goto('/admin/riders?status=PENDING_APPROVAL');
      await page
        .getByRole('table', { name: 'Riders' })
        .or(page.getByRole('list', { name: 'Riders' }))
        .waitFor();
      expect(await wcagViolations(page)).toEqual([]);

      await page.goto(YAW);
      await page.getByRole('region', { name: 'Decision' }).waitFor();
      expect(await wcagViolations(page)).toEqual([]);
      expect(await overflowOf(page)).toBeLessThanOrEqual(0);
      expect(api.unexpected).toEqual([]);
    });
  }
});

/*
 * A rider's standing (SLICE-009, Milestone B, S9.18): the *Standing* panel on the record and its four acts, against the stand-in's availability, suspension, reactivation and offboarding. The
 * words were approved on 6 December 2026 (D-09-17); the labels here are the screens' own, so that a change of a word is a change of this file too. **Written, and not run on the machine that wrote it**: the hosted
 * run is the verdict. The axe scans of its states are in `STATES` above, one test for each state at each width.
 */
test.describe('rider standing', () => {
  const standingActs = (api: RiderApi) =>
    acts(api).filter((call) => /\/(availability|suspend|reactivate|offboard)$/.test(call.path));
  const riderNamed = (api: RiderApi, id: string) => {
    const found = api.world.riders.find((each) => each.id === id);
    if (found === undefined) throw new Error(`The stand-in has no rider ${id}`);
    return found;
  };
  /** Presses an act of the panel and gives the dialog it opens. */
  async function begin(page: Page, button: string, title: string) {
    await standingPanel(page).getByRole('button', { name: button }).click();
    const dialog = page.getByRole('alertdialog', { name: title });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  // Break caught (surfaces/ops-portal.md, the rider record): a status told only by the header, or an act offered to a reader who holds none of the four keys.
  test('the panel tells a reader who holds none of the four keys the status in words and what it does and does not change, and offers no act', async ({
    page,
  }) => {
    const { api, watch } = await open(page, KWAME);

    const panel = standingPanel(page);
    await expect(panel.getByText('Active', { exact: true })).toBeVisible();
    await expect(panel.getByText(/An active rider is available for runs\./)).toBeVisible();
    await expect(panel.getByRole('button')).toHaveCount(0);
    await expect(panel.getByText(/pickup run in progress/)).toHaveCount(0);
    expect(await page.content()).not.toContain(PLANTED);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (AC-RIDER-15): an availability sent with a key, on another version than the one read, or one that restores a session; the move out ending no session.
  test('an Ops Staff sets a rider temporarily unavailable and back: the session ends with the first and none is restored by the second', async ({
    page,
  }) => {
    const { api, watch } = await open(page, KWAME, {
      permissions: OPS_STAFF,
      riders: [rider({ sessionLive: true })],
    });
    // Ops Staff holds the key of availability and no other: that is the one act the panel offers.
    await expect(
      standingPanel(page).getByRole('button', { name: 'Set availability' }),
    ).toBeVisible();
    await expect(standingPanel(page).getByRole('button')).toHaveCount(1);

    const dialog = await begin(page, 'Set availability', 'Set Kwame Mensah’s availability?');
    await expect(dialog).toContainText('A move out of Active signs the rider out');
    await dialog.getByRole('radio', { name: 'Temporarily unavailable' }).check();
    await dialog.getByRole('textbox', { name: /Note/ }).fill('Away this week');
    await dialog.getByRole('button', { name: 'Set availability', exact: true }).click();

    await expect(
      page.getByText(
        'Kwame Mensah is now temporarily unavailable. They cannot sign in or be given a run, and any session they had has ended.',
      ),
    ).toBeVisible();
    const [first] = standingActs(api);
    expect(first?.path).toBe(`/api/v1/ops/riders/${IDS.kwame}/availability`);
    expect(first?.ifMatch).toBe('"v1"');
    expect(first?.idempotencyKey).toBeUndefined();
    expect(first?.body).toEqual({ status: 'TEMPORARILY_UNAVAILABLE', note: 'Away this week' });
    expect(riderNamed(api, IDS.kwame).sessionLive).toBe(false);
    await expect(
      standingPanel(page).getByText('Temporarily unavailable', { exact: true }),
    ).toBeVisible();

    // The record is the answer's, and its version is the next act's: back to Active, which restores no session.
    const again = await begin(page, 'Set availability', 'Set Kwame Mensah’s availability?');
    await again.getByRole('radio', { name: 'Active', exact: true }).check();
    await again.getByRole('button', { name: 'Set availability', exact: true }).click();
    await expect(
      page.getByText(
        'Kwame Mensah is active again. This signs nobody in: the rider signs in on their handset.',
      ),
    ).toBeVisible();
    const [, second] = standingActs(api);
    expect(second?.ifMatch).toBe('"v2"');
    expect(second?.body).toEqual({ status: 'ACTIVE' });
    expect(riderNamed(api, IDS.kwame).sessionLive).toBe(false);
    expect(await page.content()).not.toContain(PLANTED);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (AC-RIDER-18, AC-RIDER-19): a suspension refused or hidden because the rider holds a run, the grounds lost on the way, the handset taken, or the run told as moved.
  test('a Senior Ops suspends a rider that holds a run: the grounds are kept, the handset stays, the session ends and the notice of the run stays', async ({
    page,
  }) => {
    const { api, watch } = await open(page, KWAME, {
      permissions: SENIOR_OPS,
      riders: [rider({ holdsRun: true, sessionLive: true })],
    });
    const panel = standingPanel(page);
    await expect(panel.getByText(/Kwame Mensah has a pickup run in progress\./)).toBeVisible();
    // The link is to the run itself, and is not followed here: the run is another screen's.
    await expect(
      panel.getByRole('link', { name: 'Open the run of Sat 5 Dec 2026' }),
    ).toHaveAttribute('href', `/manifests/${HELD_RUN}`);

    const dialog = await begin(page, 'Suspend rider', 'Suspend Kwame Mensah?');
    await expect(dialog).toContainText('It keeps their handset and PIN');
    await dialog.getByRole('combobox', { name: /Grounds/ }).selectOption('SAFETY_VIOLATION');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('No helmet on the Spintex road');
    await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();

    await expect(
      page.getByText(
        'Kwame Mensah is suspended. They cannot sign in or be given a run, any session they had has ended, and their handset and PIN are kept.',
      ),
    ).toBeVisible();
    const [request] = standingActs(api);
    expect(request?.path).toBe(`/api/v1/ops/riders/${IDS.kwame}/suspend`);
    expect(request?.ifMatch).toBe('"v1"');
    expect(request?.idempotencyKey).toBeUndefined();
    expect(request?.body).toEqual({
      grounds: 'SAFETY_VIOLATION',
      reason: 'No helmet on the Spintex road',
    });
    const found = riderNamed(api, IDS.kwame);
    expect(found.status).toBe('SUSPENDED');
    expect(found.sessionLive).toBe(false);
    expect(found.has_active_device).toBe(true);
    expect(api.world.devices[IDS.kwame]?.[0]?.status).toBe('ACTIVE');
    // The panel is the answer's: the grounds in words, the acts that follow a suspension, and the run, which nothing here moved.
    await expect(panel.getByText('Safety violation', { exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Reactivate rider' })).toBeVisible();
    await expect(panel.getByText(/has a pickup run in progress/)).toBeVisible();
    expect(await page.content()).not.toContain(PLANTED);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (AC-RIDER-20): a reactivation that restores a session, leaves the grounds on the record, or can be made by a session that holds no lift key.
  test('a Senior Ops reactivates a suspended rider with a reason: the rider is active, the grounds are gone and no session is restored', async ({
    page,
  }) => {
    const { api } = await open(page, AMA, { permissions: SENIOR_OPS });
    const panel = standingPanel(page);
    await expect(panel.getByText('Policy or conduct violation', { exact: true })).toBeVisible();
    await expect(panel.getByRole('button')).toHaveText(['Reactivate rider', 'Offboard rider']);

    const dialog = await begin(page, 'Reactivate rider', 'Reactivate Ama Boateng?');
    await expect(dialog).toContainText('It does not sign them in');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Retrained and returned the bag');
    await dialog.getByRole('button', { name: 'Reactivate', exact: true }).click();

    await expect(
      page.getByText(
        'Ama Boateng is active again. This signs nobody in: the rider signs in on their handset.',
      ),
    ).toBeVisible();
    const [request] = standingActs(api);
    expect(request?.path).toBe(`/api/v1/ops/riders/${IDS.ama}/reactivate`);
    expect(request?.ifMatch).toBe('"v1"');
    expect(request?.idempotencyKey).toBeUndefined();
    expect(request?.body).toEqual({ reason: 'Retrained and returned the bag' });
    expect(riderNamed(api, IDS.ama).sessionLive).not.toBe(true);
    await expect(panel.getByText('Policy or conduct violation')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Reactivate rider' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Set availability' })).toBeVisible();
  });

  // Break caught (AC-RIDER-21, AC-RIDER-22): an offboarding that names a second approver it does not have, leaves the handset bound, or offers an act to a rider who has left.
  test('a Senior Ops offboards a rider: it says what cannot be undone, names no second approver, ends the handset and offers no act after', async ({
    page,
  }) => {
    const { api, watch } = await open(page, KWAME, {
      permissions: SENIOR_OPS,
      riders: [rider({ sessionLive: true })],
    });

    const dialog = await begin(page, 'Offboard rider', 'Offboard Kwame Mensah?');
    await expect(dialog).toContainText('Offboarding cannot be undone.');
    await expect(dialog).toContainText('any handset bound to them is revoked');
    await expect(dialog).toContainText('Nothing is deleted');
    await expect(dialog).not.toContainText(/approv|second|another officer/i);
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Left the company');
    await dialog.getByRole('button', { name: 'Offboard', exact: true }).click();

    await expect(
      page.getByText(
        'Kwame Mensah is offboarded, for good. Any session has ended and any handset is revoked. Nothing was deleted.',
      ),
    ).toBeVisible();
    const [request] = standingActs(api);
    expect(request?.path).toBe(`/api/v1/ops/riders/${IDS.kwame}/offboard`);
    expect(request?.ifMatch).toBe('"v1"');
    expect(request?.idempotencyKey).toBeUndefined();
    expect(request?.body).toEqual({ reason: 'Left the company' });
    const found = riderNamed(api, IDS.kwame);
    expect(found.status).toBe('OFFBOARDED');
    expect(found.sessionLive).toBe(false);
    // Nothing is deleted: the device is kept as history, revoked.
    expect(api.world.devices[IDS.kwame]?.[0]?.status).toBe('REVOKED');
    await expect(standingPanel(page).getByRole('button')).toHaveCount(0);
    await expect(
      page
        .getByRole('table', { name: 'Devices of the rider' })
        .or(page.getByRole('list', { name: 'Devices of the rider' })),
    ).toContainText('Revoked');
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a request that leaves the browser with the grounds or the reason missing, so that a refusal is learned from the server after a round trip.
  test('the grounds and the reason are asked for at their fields before anything is sent, and focus goes to the first', async ({
    page,
  }) => {
    const { api } = await open(page, KWAME, { permissions: SENIOR_OPS });
    const dialog = await begin(page, 'Suspend rider', 'Suspend Kwame Mensah?');

    await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();

    await expect(dialog.getByText('Choose the grounds of the suspension.')).toBeVisible();
    await expect(dialog.getByText('Say why this rider is suspended.')).toBeVisible();
    await expect(dialog.getByRole('combobox', { name: /Grounds/ })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(dialog.getByRole('combobox', { name: /Grounds/ })).toBeFocused();
    expect(standingActs(api)).toEqual([]);
  });

  // Break caught: a free text the API refuses (an address in it) told in a banner nobody can connect to the field, or the words typed lost with it.
  test('a reason the server refuses is told at the reason, with the words kept', async ({
    page,
  }) => {
    const { api } = await open(page, KWAME, { permissions: SENIOR_OPS });
    const dialog = await begin(page, 'Offboard rider', 'Offboard Kwame Mensah?');
    const reason = dialog.getByRole('textbox', { name: /Reason/ });
    await reason.fill('Write to ama@example.test about it');
    await dialog.getByRole('button', { name: 'Offboard', exact: true }).click();

    await expect(reason).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByText(/The reason was not accepted\./).first()).toBeVisible();
    await expect(reason).toHaveValue('Write to ama@example.test about it');
    expect(riderNamed(api, IDS.kwame).status).toBe('ACTIVE');
  });

  // Break caught (surfaces/ops-portal.md, the rider record): the three refusals told as one, with a diagnostic, a role or a key.
  for (const [code, status, words] of [
    ['PERMISSION_DENIED', 403, 'Your account can’t do this.'],
    ['HUB_SCOPE_VIOLATION', 403, 'You can’t act on a rider of another hub.'],
  ] as const) {
    test(`a refusal as ${code} is told in plain words and the dialog stays`, async ({ page }) => {
      const { api } = await open(page, KWAME, {
        permissions: SENIOR_OPS,
        refuseNext: { status, code },
      });
      const dialog = await begin(page, 'Suspend rider', 'Suspend Kwame Mensah?');
      await dialog.getByRole('combobox', { name: /Grounds/ }).selectOption('SECURITY_BREACH');
      await dialog.getByRole('textbox', { name: /Reason/ }).fill('Shared a handset');
      await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();

      await expect(dialog.getByText(words)).toBeVisible();
      await expect(dialog).not.toContainText(
        /Diagnostic text|Senior Ops|Ops Staff|Platform Admin|staff\./,
      );
      await expect(dialog.getByRole('textbox', { name: /Reason/ })).toHaveValue('Shared a handset');
      expect(riderNamed(api, IDS.kwame).status).toBe('ACTIVE');
    });
  }

  // Break caught: an act sent by a session whose key was withdrawn since the page was read, which the server refuses and the page tells without a role or a key.
  test('a session whose key was withdrawn meanwhile is refused in plain words', async ({
    page,
  }) => {
    const { api } = await open(page, KWAME, { permissions: SENIOR_OPS });
    const dialog = await begin(page, 'Offboard rider', 'Offboard Kwame Mensah?');
    api.world.permissions = OPS_STAFF;
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Left the company');
    await dialog.getByRole('button', { name: 'Offboard', exact: true }).click();

    await expect(dialog.getByText('Your account can’t do this.')).toBeVisible();
    expect(riderNamed(api, IDS.kwame).status).toBe('ACTIVE');
  });

  // Break caught (surfaces/ops-portal.md, `stale/conflict`): an act kept after another officer changed the rider, so that it is sent again on what was not read again, or the words typed lost with it.
  test('a rider that changed under the officer is told with Reload, the choice is cleared and the words are kept', async ({
    page,
  }) => {
    const { api } = await open(page, KWAME, { permissions: SENIOR_OPS });
    const panel = standingPanel(page);
    await expect(panel.getByRole('button', { name: 'Suspend rider' })).toBeVisible();
    // Another officer changed the rider after this one read it: its version moved.
    riderNamed(api, IDS.kwame).version += 1;

    const dialog = await begin(page, 'Suspend rider', 'Suspend Kwame Mensah?');
    await dialog.getByRole('combobox', { name: /Grounds/ }).selectOption('SECURITY_BREACH');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Shared a handset');
    await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();
    await expect(dialog.getByText(CHANGED)).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    // The record says so too, with Reload; nothing is offered on what was not read again, and the stale version was sent once.
    await expect(page.getByText(CHANGED)).toBeVisible();
    await expect(panel.getByRole('button')).toHaveCount(0);
    expect(standingActs(api)).toHaveLength(1);
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(page.getByText(CHANGED)).toHaveCount(0);

    const again = await begin(page, 'Suspend rider', 'Suspend Kwame Mensah?');
    await expect(again.getByRole('combobox', { name: /Grounds/ })).toHaveValue('');
    await expect(again.getByRole('textbox', { name: /Reason/ })).toHaveValue('Shared a handset');
    await again.getByRole('combobox', { name: /Grounds/ }).selectOption('SECURITY_BREACH');
    await again.getByRole('button', { name: 'Suspend', exact: true }).click();
    await expect(page.getByText(/^Kwame Mensah is suspended\./)).toBeVisible();
    // The second send carries the version read after the reload.
    expect(standingActs(api)[1]?.ifMatch).toBe('"v2"');
  });

  // Break caught: an answer that never arrived told as a refusal, or with a retry for an act that takes no key (sent again after it was done it would meet a record that has moved).
  test('a lost answer says it is not known whether the act was done, offers the record and no retry', async ({
    page,
  }) => {
    const { api } = await open(page, KWAME, { permissions: SENIOR_OPS, dropNext: true });
    const dialog = await begin(page, 'Offboard rider', 'Offboard Kwame Mensah?');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Left the company');
    await dialog.getByRole('button', { name: 'Offboard', exact: true }).click();

    await expect(dialog).toContainText('We could not confirm whether this was done.');
    await expect(dialog.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Check the record' }).click();

    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(riderNamed(api, IDS.kwame).status).toBe('ACTIVE');
    expect(standingActs(api)).toHaveLength(1);
  });

  // Break caught: an act a keyboard cannot reach, a dialog that does not take focus, or one that does not give it back to the act that opened it.
  test('the acts are reached by Tab in the order of the panel, and the dialog gives focus back to the act that opened it', async ({
    page,
  }) => {
    await open(page, KWAME, { permissions: SENIOR_OPS });
    await expect(standingPanel(page).getByRole('button', { name: 'Offboard rider' })).toBeVisible();

    const names = await reachableNames(page, false);
    expect(names.indexOf('Set availability')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('Set availability')).toBeLessThan(names.indexOf('Suspend rider'));
    expect(names.indexOf('Suspend rider')).toBeLessThan(names.indexOf('Offboard rider'));

    const suspend = standingPanel(page).getByRole('button', { name: 'Suspend rider' });
    await suspend.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('alertdialog', { name: 'Suspend Kwame Mensah?' });
    await expect(dialog).toBeVisible();
    expect(await focusPlace(page)).toBe('dialog');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(suspend).toBeFocused();
  });
});
