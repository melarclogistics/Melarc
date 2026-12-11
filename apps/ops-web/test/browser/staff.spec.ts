import type { Page } from '@playwright/test';
import { expect, test } from './support/guarded-test';

import { reachableNames, watchPage, wcagViolations } from './support/page';
import { expectShellAround, openAccountMenu, primaryNav } from './support/shell';
import { disturbTheFit, expectCardsOfTheFit, frames, markNode, stillThere } from './support/fit';
import { withScrollbars } from './support/scrollbars';
import { expectNoTableScrollsSideways } from './support/tables';
import {
  ama,
  AUTHORITY,
  EVERYTHING,
  IDS,
  kofi,
  me,
  openChange,
  PLANTED,
  STANDING,
  stubStaffApi,
  world,
  type Identity,
  type StaffApi,
  type World,
} from './support/staff-api';

/**
 * The six signed-in screens (S0.44) in a real browser: the landing, `/admin/staff` with the approver's queue, `/admin/staff/new`,
 * `/admin/staff/{id}`, `/admin/staff/{id}/mfa/reset` and `/admin/sessions`; and `/admin/staff/{id}/mfa/enrol` (D-09-22). What jsdom cannot show is here: the native modal dialog (the page
 * behind it inert, Tab kept inside it, focus given back to what opened it), the move of focus to a new page's heading, the exact `If-Match` a
 * real browser sends, times shown in Accra whatever the machine's zone, the keyboard order and the focus ring, and every screen with axe at the
 * verified widths.
 *
 * The same file runs against the production build and against the development server (strict mode runs every effect twice). The API is a small
 * stateful stand-in with a credential planted in answers that never carry one, so that a screen which could display one would. The pages hold
 * answers shaped like credentials, so these tests turn tracing, screenshots and video off for their own contexts (playwright.config.ts).
 */
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 320, height: 640 },
] as const;

async function overflowOf(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

/** Opens a path as a person who holds the keys of `kind` would, against a world the test shapes. */
async function open(
  page: Page,
  path: string,
  setup: Partial<World> = {},
): Promise<{ api: StaffApi; watch: ReturnType<typeof watchPage> }> {
  const watch = watchPage(page);
  const api = await stubStaffApi(page, world(setup));
  await page.goto(path);
  return { api, watch };
}

/** What has focus, as a person would say it: in a dialog, `outside` it, or `document` for the body (where a browser's own interface lies). */
const focusPlace = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) return 'document';
    return active.closest('dialog') === null ? 'outside' : 'dialog';
  });

const focusedIs = (page: Page, name: string) =>
  expect(page.getByRole('heading', { level: 1, name })).toBeFocused();

const acts = (api: StaffApi) => api.calls.filter((call) => call.method === 'POST');

/** A person's standing (SLICE-009, Milestone C): the record of the person it is worked on, the signed-in person's own, and the panel where the acts are. */
const KOFI = `/admin/staff/${IDS.kofi}`;
const OWN = `/admin/staff/${IDS.me}`;
/** The keys of an officer who works the standing of a person: the identity screens' own, and the three of the acts. */
const SENIOR = [...EVERYTHING, ...STANDING];
const standingPanel = (page: Page) => page.getByRole('region', { name: 'Standing' });
/** What the officer is told when a profile changed under an act of the standing (approved 6 December 2026, D-09-17). */
const CHANGED = 'This profile changed. Nothing was changed: reload it, then choose again.';
/** An Ops Staff member whose profile is active: the person the acts of the standing are worked on. */
const working = (overrides: Partial<Identity> = {}): Identity =>
  kofi({ status: 'ACTIVE', approved_by: IDS.me, ...overrides });
/** A person's authority (SLICE-009, Milestone D): the keys of an officer who proposes and decides a change of role, and the panel where the acts are. */
const ROLE_OFFICER = [...EVERYTHING, ...AUTHORITY];
const authorityPanel = (page: Page) => page.getByRole('region', { name: 'Authority' });
/** D-09-22: an active person in a role that signs in without an authenticator, who has a password and none: the person the link to a first one may be sent to. */
const mayBeSentALink = (): Identity =>
  kofi({ status: 'ACTIVE', approved_by: IDS.me, mfa_first_enrolment_state: 'ELIGIBLE' });
/** Sends the link to a first authenticator from its page, with its one reason. */
async function sendTheLink(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Send link' }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog
    .getByRole('combobox', { name: 'Reason (required)' })
    .selectOption('MFA_ROLE_NEEDS_AUTHENTICATOR');
  await dialog.getByRole('button', { name: 'Send link' }).click();
}

test.describe('moving through the screens', () => {
  // Break caught: a navigation that leaves focus where the link was, so that a screen reader says nothing about the new page.
  test('the landing counts what waits, and each step lands on the new page’s heading', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/');

    await expect(
      page.getByRole('link', { name: 'Staff profiles waiting for approval' }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Staff profiles waiting for approval' }).click();

    await expect(page).toHaveURL('/admin/staff?view=waiting');
    await focusedIs(page, 'Staff');
    await page.getByRole('link', { name: 'Kofi Boateng' }).click();
    await focusedIs(page, 'Kofi Boateng');
    await expect(page).toHaveURL(`/admin/staff/${IDS.kofi}`);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  test('the sidebar offers what the keys allow and marks where the person is; the New menu and the account menu offer the rest', async ({
    page,
  }) => {
    await open(page, '/admin/staff');

    const menu = primaryNav(page);
    // The names of the entries (what each is called; the count beside one is the server's, and is asserted on the line below). The page that adds a
    // staff profile is an action of the New menu, and the person's own trusted browsers a page of the account menu: neither is an entry here.
    await expect(menu.locator('.ui-sidebar__label')).toHaveText(['My work', 'Staff', 'Sessions']);
    await expect(menu.getByRole('link', { name: /^Staff(?: |$)/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(menu.locator('[aria-current="page"]')).toHaveCount(1);
    // The one profile that waits is counted beside the entry of the queue it is in (task C1).
    await expect(menu.getByRole('link', { name: 'Staff 1 waiting for approval' })).toBeVisible();

    await page.getByRole('button', { name: 'New' }).click();
    // The key that adds a staff profile adds a rider as well (SLICE-009, Milestone A: *New rider*), so the menu offers both to its holder.
    await expect(page.getByRole('menuitem')).toHaveText(['Add a staff profile', 'New rider']);
    await page.getByRole('menuitem', { name: 'Add a staff profile' }).click();
    await expect(page).toHaveURL('/admin/staff/new');
    await focusedIs(page, 'Add a staff profile');
    // The page lies under "Staff": it is the entry that stays current while the person is there.
    await expect(menu.getByRole('link', { name: /^Staff(?: |$)/ })).toHaveAttribute(
      'aria-current',
      'page',
    );

    const account = await openAccountMenu(page);
    await expect(account.getByRole('menuitem')).toHaveText(['Trusted browsers', 'Sign out']);
    await expect(account.getByRole('menuitemradio')).toHaveText(['System', 'Light', 'Dark']);
  });

  // Break caught: a screen that exists but that nothing in the menu leads to (found on the real stack: the sessions page could be
  // reached only from a profile). The entry opens it with nobody chosen, and the page says how to choose.
  test('the menu leads to the sessions page, which says how to choose a person', async ({
    page,
  }) => {
    await open(page, '/admin/staff');

    const menu = primaryNav(page);
    await menu.getByRole('link', { name: 'Sessions' }).click();

    await expect(page).toHaveURL('/admin/sessions');
    await expect(menu.locator('[aria-current="page"]')).toHaveText(['Sessions']);
    await expect(page.getByRole('heading', { level: 1, name: 'Sessions' })).toBeVisible();
    await expect(page.getByText('Choose a person first')).toBeVisible();
  });

  test('a person who cannot read staff sees no entry for it, and is told what the account cannot do', async ({
    page,
  }) => {
    await open(page, '/admin/staff', {
      permissions: ['staff.identity.create', 'permission.assignable_bundle.read'],
    });

    await expect(
      page.getByRole('heading', { level: 1, name: 'You do not have access to this page' }),
    ).toBeVisible();
    await expect(
      page.getByText('Your account can’t see staff profiles. Ask an administrator for access.'),
    ).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText('staff.read');
    await expect(
      page
        .getByRole('navigation', { name: 'Primary' })
        .getByRole('link', { name: /^Staff(?: |$)/ }),
    ).toHaveCount(0);
  });

  // Break caught: a link-button that shows no focus ring, or one a keyboard cannot reach.
  test('the primary action is a link a keyboard reaches, and it shows where focus is', async ({
    page,
  }) => {
    await open(page, '/admin/staff');
    await page.getByRole('heading', { level: 1, name: 'Staff' }).waitFor();

    // The claim does not depend on which key an engine reaches a link with (Safari's Tab leaves links out of the order and Option+Tab reaches them: `stepIncludingLinks`):
    // the link is among the stops that a person who can reach links walks, and it draws a ring when it has focus. It is asserted in every engine.
    const names = await reachableNames(page, true);
    expect(names).toContain('Add a staff profile');
    const link = page.getByRole('main').getByRole('link', { name: 'Add a staff profile' });
    await link.focus();
    const ring = await link.evaluate((element) => {
      const style = getComputedStyle(element);
      return { style: style.outlineStyle, width: style.outlineWidth };
    });
    expect(ring.style).not.toBe('none');
    expect(ring.width).not.toBe('0px');
  });
});

test.describe('the lists, drawn for the room they have', () => {
  const queueTable = (page: Page, name: string) => page.getByRole('table', { name });
  const queueCards = (page: Page, name: string) => page.getByRole('list', { name });

  // Break caught (the review of 499399c, kept for these lists): a list drawn as cards at 1280 px with the menu open, a box of about 61rem, though its table has room for every
  // column, or a table squeezed into a phone. The room is the table's box and not the screen.
  test('keeps the staff table, with every column, at 1280 px with the menu open, and no cards', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { watch } = await open(page, '/admin/staff?view=all');

    const table = queueTable(page, 'Staff profiles');
    await expect(table).toBeVisible();
    await expect(table.getByRole('columnheader')).toHaveText([
      'Name / work email',
      'Status',
      'Role',
      'Hub',
    ]);
    await expect(table.getByRole('row')).toHaveCount(3);
    await expect(queueCards(page, 'Staff profiles')).toHaveCount(0);
    // The stand-in plants a password hash in each profile the list answers with; the table's markup, attributes included, has no place for it.
    expect(await page.content()).not.toContain(PLANTED);
    expect(await overflowOf(page)).toBeLessThanOrEqual(0);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (the Product Owner, 10 November 2026: no table scrolls sideways): a staff table whose box (about 41rem at 768 px, the menu a rail) scrolls sideways, so that the person has to scroll
  // to see who is waiting: here a work email that cannot be broken is as long as a real one can be, and its cell must wrap it (a cell that keeps it on a line, planted back, is what this holds
  // against). The order the lesser columns go in is the unit test's (the marks) and the kit's (the fit); here it is only that the box does not scroll and nothing is cut off.
  test('keeps the staff table whole at 768 px: no sideways scroll, a long email whole, the name and the status in view', async ({
    page,
  }) => {
    const longEmail =
      'nana.akosua.frimpomaa.ofori-atta.the-second@melarc-logistics-ghana.example.test';
    await page.setViewportSize({ width: 768, height: 900 });
    const { watch } = await open(page, '/admin/staff?view=all', {
      identities: [
        kofi({ full_name: 'Nana Akosua Frimpomaa Ofori-Atta', work_email: longEmail }),
        ama(),
      ],
    });

    const table = queueTable(page, 'Staff profiles');
    await expect(table).toBeVisible();
    await expect(queueCards(page, 'Staff profiles')).toHaveCount(0);
    expect(
      await page
        .locator('.ui-data-table__scroller')
        .evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(0);
    await expect(table.getByRole('columnheader', { name: 'Name / work email' })).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Status' })).toBeVisible();
    await expect(table.getByText(longEmail)).toBeVisible();
    expect(await overflowOf(page)).toBeLessThanOrEqual(0);
    expect(watch.problems).toEqual([]);
  });

  test('draws the staff as cards with every fact of a person at 390 px, and no table', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { watch } = await open(page, '/admin/staff?view=all');

    const cards = queueCards(page, 'Staff profiles');
    await expect(cards).toBeVisible();
    await expect(cards.getByRole('listitem')).toHaveCount(2);
    await expect(queueTable(page, 'Staff profiles')).toHaveCount(0);
    const first = cards.getByRole('listitem').first();
    // Each card keeps a heading, the name, for heading navigation, and it is the link to the profile.
    await expect(first.getByRole('heading', { level: 2 })).toHaveText('Kofi Boateng');
    await expect(first.getByRole('link', { name: 'Kofi Boateng' })).toHaveAttribute(
      'href',
      `/admin/staff/${IDS.kofi}`,
    );
    for (const fact of [
      'Waiting for approval',
      'kofi.boateng@example.test',
      'Ops Staff',
      'Accra Central',
    ]) {
      await expect(first).toContainText(fact);
    }
    // Break caught (the security review of run 5, Stage 5.1): a credential drawn in a card, or in an attribute, which a look at the table at 1280 px or at the text cannot see. The stand-in
    // plants a password hash in each profile it answers with; the whole document is read, attributes included.
    expect(await page.content()).not.toContain(PLANTED);
    expect(await overflowOf(page)).toBeLessThanOrEqual(0);
    expect(watch.problems).toEqual([]);
  });

  test('draws the sessions of a person as a table at 1280 px and as cards, with their act, at 390 px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { watch } = await open(
      page,
      `/admin/sessions?principal_type=STAFF&principal_id=${IDS.kofi}`,
    );
    const table = queueTable(page, 'Open sessions');
    await expect(table.getByRole('columnheader')).toHaveText([
      'Started',
      'Last active',
      'Expires',
      'Action',
    ]);
    await expect(queueCards(page, 'Open sessions')).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    const cards = queueCards(page, 'Open sessions');
    await expect(cards).toBeVisible();
    await expect(cards.getByRole('listitem')).toHaveCount(2);
    await expect(table).toHaveCount(0);
    const first = cards.getByRole('listitem').first();
    await expect(first).toContainText('23 Oct, 09:15');
    await expect(first).toContainText('23 Oct, 16:00');
    await expect(
      first.getByRole('button', { name: 'End session started 23 Oct, 08:00' }),
    ).toBeVisible();
    // Break caught (the security review of run 5, Stage 5.1): a session's token or its hash drawn in a card, or in an attribute of one (the stand-in plants both in each session it answers
    // with). The table of 1280 px is read in its own test; the cards, which are another drawing, are read here, as the whole document.
    expect(await page.content()).not.toContain(PLANTED);
    // Break caught: an act drawn in a card and covered by something over the card, so that it is seen and cannot be pressed.
    await first.getByRole('button', { name: 'End session started 23 Oct, 08:00' }).click();
    await expect(page.getByRole('alertdialog', { name: 'End this session?' })).toBeVisible();
    expect(await overflowOf(page)).toBeLessThanOrEqual(0);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (the Product Owner, 10 November 2026: no table scrolls sideways): a table that is wider than its box at 768 px (the menu a rail, a box of about 41rem), so that its box scrolls
  // sideways and the act at the end of each row is out of view. The sessions of a person and a person's own trusted browsers are tables there, with every column, and do not scroll.
  for (const [name, path, table, columns] of [
    [
      'the sessions of a person',
      `/admin/sessions?principal_type=STAFF&principal_id=${IDS.kofi}`,
      'Open sessions',
      ['Started', 'Last active', 'Expires', 'Action'],
    ],
    [
      'the trusted browsers of the person',
      '/account/trusted-browsers',
      'Your trusted browsers',
      ['Browser', 'Added', 'Last used', 'Ends', 'Action'],
    ],
  ] as const) {
    test(`keeps ${name} a whole table at 768 px: every column, and no sideways scroll`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 768, height: 1024 });
      const { watch } = await open(page, path);

      const found = queueTable(page, table);
      await expect(found).toBeVisible();
      await expect(found.getByRole('columnheader')).toHaveText([...columns]);
      await expect(queueCards(page, table)).toHaveCount(0);
      expect(
        await page
          .locator('.ui-data-table__scroller')
          .evaluate((element) => element.scrollWidth - element.clientWidth),
      ).toBeLessThanOrEqual(0);
      expect(await overflowOf(page)).toBeLessThanOrEqual(0);
      expect(watch.problems).toEqual([]);
    });
  }

  test('draws the trusted browsers as a table at 1280 px and as cards, with their removal, at 390 px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { api, watch } = await open(page, '/account/trusted-browsers');
    const table = queueTable(page, 'Your trusted browsers');
    await expect(table.getByRole('columnheader')).toHaveText([
      'Browser',
      'Added',
      'Last used',
      'Ends',
      'Action',
    ]);
    await expect(queueCards(page, 'Your trusted browsers')).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    const cards = queueCards(page, 'Your trusted browsers');
    await expect(cards).toBeVisible();
    await expect(cards.getByRole('listitem')).toHaveCount(2);
    await expect(table).toHaveCount(0);
    const second = cards.getByRole('listitem').nth(1);
    await expect(second.getByRole('heading', { level: 2 })).toHaveText('Safari on macOS');
    await expect(second).toContainText('Not used yet');
    await expect(cards.getByRole('listitem').first()).toContainText('This browser');
    // Break caught (the security review of run 5, Stage 5.1): a credential or its hash drawn in a card, or in an attribute of one (the stand-in plants both in each browser it answers
    // with), which the check of the table at 1280 px, made as text, cannot see. The whole document is read.
    expect(await page.content()).not.toContain(PLANTED);
    // Pressed from the card, the removal asks first and sends nothing until it is confirmed.
    await second.getByRole('button', { name: 'Remove Safari on macOS' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove this browser?' });
    await expect(dialog).toBeVisible();
    expect(api.calls.filter((call) => call.method === 'DELETE')).toHaveLength(0);
    expect(await overflowOf(page)).toBeLessThanOrEqual(0);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('the lists with no views and no filters', () => {
  /** The room between the top of the page card and the header row of the table inside it. */
  async function roomAbove(page: Page, label: string): Promise<number> {
    const table = page.getByRole('table', { name: label });
    await expect(table).toBeVisible();
    const head = await table.getByRole('row').first().boundingBox();
    const card = await table
      .locator(
        'xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ui-panel ")][1]',
      )
      .boundingBox();
    expect(head).not.toBeNull();
    expect(card).not.toBeNull();
    return (head?.y ?? 0) - (card?.y ?? 0);
  }

  // Break caught (the Product Owner's review of 499399c, Stage 3 item 7, found again in the pictures of run 5): an empty band above the table of a queue that has no views, no filters and no
  // notice: the page card has no header, so it took 24px of its own above its content, and the body 16px more, above a header row that has nothing above it. The card's border is 1px.
  test('start the sessions table at the top of the page card, with no empty band above it', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, `/admin/sessions?principal_type=STAFF&principal_id=${IDS.kofi}`);

    expect(await roomAbove(page, 'Open sessions')).toBeLessThanOrEqual(2);
  });

  test('start the person’s own trusted browsers at the top of the page card, with no empty band above them', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, '/account/trusted-browsers');

    expect(await roomAbove(page, 'Your trusted browsers')).toBeLessThanOrEqual(2);
  });
});

test.describe('times', () => {
  // Break caught: a time shown in the machine's zone: the same instant would read differently on every laptop that opens the page.
  test.describe('whatever the machine’s zone', () => {
    test.use({ timezoneId: 'Pacific/Auckland' });

    test('are shown in Accra, 24-hour, with no zone label', async ({ page }) => {
      await open(page, `/admin/sessions?principal_type=STAFF&principal_id=${IDS.kofi}`);

      const table = page.getByRole('table', { name: 'Open sessions' });
      await expect(table.getByText('23 Oct, 08:00')).toBeVisible();
      await expect(table.getByText('23 Oct, 16:00')).toBeVisible();
      await expect(table.getByText('22 Oct, 07:05')).toBeVisible();
      expect(await table.innerText()).not.toMatch(/GMT|UTC|AM|PM/);
    });
  });
});

test.describe('approving and rejecting', () => {
  // Break caught: a modal that leaves the page behind it reachable, that lets Tab out, or that loses the person's place when it closes.
  test('the dialog keeps Tab inside it and gives focus back to the button that opened it', async ({
    page,
  }) => {
    await open(page, `/admin/staff/${IDS.kofi}`);
    const approve = page.getByRole('button', { name: 'Approve profile' });
    // Opened with the keyboard, as a keyboard user does: Safari's engine does not focus a button that is clicked, so a click leaves nothing to give back.
    await approve.focus();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('alertdialog', { name: 'Approve Kofi Boateng?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    for (let step = 0; step < 8; step += 1) {
      await page.keyboard.press('Tab');
      // In the dialog, or on the document (where a browser's own interface lies): never on the page behind it.
      expect(await focusPlace(page), `Tab ${String(step + 1)}`).not.toBe('outside');
    }
    // A script cannot focus what is behind a modal dialog.
    const reached = await page.evaluate(() => {
      const behind = [...document.querySelectorAll('button')].find(
        (candidate) =>
          candidate.textContent === 'Reject profile' && candidate.closest('dialog') === null,
      );
      behind?.focus();
      return behind !== undefined && document.activeElement === behind;
    });
    expect(reached).toBe(false);

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(approve).toBeFocused();
  });

  // Break caught: a decision sent without the version the browser read, or with another one: a silent overwrite of a record that moved.
  test('approving sends the exact version it read, says it is done and puts focus on the news', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/admin/staff/${IDS.kofi}`);
    await page.getByRole('button', { name: 'Approve profile' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Approve profile' }).click();

    const news = page.getByText(
      'Kofi Boateng is approved. A setup link is on its way to kofi.boateng@example.test.',
    );
    await expect(news).toBeVisible();
    await expect(page.locator('.staff-notice')).toBeFocused();
    await expect(page.locator('.ui-status-badge', { hasText: 'Active' })).toBeVisible();
    const [call] = acts(api);
    expect(call?.path).toBe(`/api/v1/staff-identities/${IDS.kofi}/approve`);
    expect(call?.ifMatch).toBe('"v1"');
    expect(call?.idempotencyKey).toBeUndefined();
    expect(call?.body).toEqual({ approved: true });
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  test('a record that moved is a conflict that is explained, and reloading shows where it stands', async ({
    page,
  }) => {
    const { api } = await open(page, `/admin/staff/${IDS.kofi}`, {});
    api.world.moveVersionBeforeNextAct = true;
    await page.getByRole('button', { name: 'Approve profile' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Approve profile' }).click();

    await expect(
      page.getByText(
        /changed after you opened it, perhaps because someone else has already decided it/,
      ),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Reload the record' }).click();

    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.locator('.ui-status-badge', { hasText: 'Active' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve profile' })).toHaveCount(0);
  });

  test('rejecting asks for a reason from the catalogue of rejections and says the profile is rejected', async ({
    page,
  }) => {
    const { api } = await open(page, `/admin/staff/${IDS.kofi}`);
    await page.getByRole('button', { name: 'Reject profile' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Reject Kofi Boateng?' });
    await dialog
      .getByRole('combobox', { name: 'Reason (required)' })
      .selectOption('NOT_A_REAL_HIRE');
    await dialog.getByRole('button', { name: 'Reject profile' }).click();

    await expect(page.getByText('The profile of Kofi Boateng is rejected.')).toBeVisible();
    const reasonRequest = api.calls.find((call) => call.path === '/api/v1/reason-definitions');
    expect(reasonRequest?.search).toContain('operation=approveStaffIdentity');
    expect(reasonRequest?.search).toContain('branch=APPROVAL_REJECTED');
    expect(acts(api)[0]?.body).toEqual({ approved: false, reason_code: 'NOT_A_REAL_HIRE' });
  });
});

test.describe('a credential has nowhere to go', () => {
  // Break caught (ops-portal.md section 7): the grant shown to the administrator who reset the factor. The stand-in plants one in the answer.
  test('the reset shows how many sessions ended and when the link lapses, and never the link', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `/admin/staff/${IDS.ama}/mfa/reset`);
    await page.getByRole('button', { name: 'Reset authenticator' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('combobox', { name: 'Reason (required)' }).selectOption('PHONE_LOST');
    await dialog.getByRole('button', { name: 'Reset authenticator' }).click();

    await expect(page.getByRole('heading', { name: 'Authenticator reset' })).toBeVisible();
    await expect(page.getByText('2 sessions were ended.')).toBeVisible();
    await expect(page.getByText(/It works until 23 Oct, 08:30\./)).toBeVisible();
    expect(await page.content()).not.toContain(PLANTED);
    expect(await page.evaluate(() => document.body.innerText)).not.toContain(PLANTED);
    await expect(page.locator('input, textarea, canvas, code')).toHaveCount(0);
    expect(
      await page.evaluate(async () => ({
        local: localStorage.length,
        session: sessionStorage.length,
        databases: (await indexedDB.databases()).length,
      })),
    ).toEqual({ local: 0, session: 0, databases: 0 });
    expect(acts(api)[0]?.ifMatch).toBe('"v1"');
    expect(acts(api)[0]?.idempotencyKey).toBeUndefined();
    expect(watch.problems).toEqual([]);
  });

  // Break caught (D-09-22, AC-STAFFADM-26, ops-portal.md section 7): the link to a first authenticator shown to the officer who sent it, who could then begin another person's enrolment with
  // it. The stand-in plants one in the answer.
  test('the link to a first authenticator says where it went and until when, and never the link', async ({
    page,
  }) => {
    const { api, watch } = await open(page, `${KOFI}/mfa/enrol`, {
      identities: [mayBeSentALink()],
    });

    await sendTheLink(page);

    await expect(page.getByRole('heading', { name: 'Link sent' })).toBeVisible();
    await expect(
      page.getByText(
        'A link to set up an authenticator is on its way to kofi.boateng@example.test. It works until 23 Oct, 08:30.',
      ),
    ).toBeVisible();
    expect(await page.content()).not.toContain(PLANTED);
    await expect(page.locator('input, textarea, canvas, code')).toHaveCount(0);
    expect(acts(api)).toHaveLength(1);
    expect(acts(api)[0]?.path).toBe(`/api/v1/ops/staff/${IDS.kofi}/mfa/enrol`);
    expect(acts(api)[0]?.ifMatch).toBe('"v1"');
    expect(acts(api)[0]?.idempotencyKey).toBeUndefined();
    expect(acts(api)[0]?.body).toEqual({ reason_code: 'MFA_ROLE_NEEDS_AUTHENTICATOR' });
    expect(watch.problems).toEqual([]);
  });

  test('a profile never shows a hash or a token the server should not have sent, and a new setup link shows none', async ({
    page,
  }) => {
    // A new first setup link is for an active profile that has no password yet, so one with no authenticator.
    const { api } = await open(page, `/admin/staff/${IDS.ama}`, {
      identities: [ama({ status: 'ACTIVE', approved_by: IDS.me })],
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Ama Mensah' })).toBeVisible();
    await page.getByRole('button', { name: 'Send a new setup link' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('combobox', { name: 'Reason (required)' }).selectOption('EMAIL_LOST');
    await dialog.getByRole('button', { name: 'Send new link' }).click();

    await expect(
      page.getByText(
        /A new setup link is on its way to ama\.mensah@example\.test\. It works until 23 Oct, 08:30\./,
      ),
    ).toBeVisible();
    expect(await page.content()).not.toContain(PLANTED);
    expect(acts(api)[0]?.path).toBe(`/api/v1/ops/staff/${IDS.ama}/credential/setup/reissue`);
  });

  test('a session list shows nothing of a session’s credential', async ({ page }) => {
    await open(page, `/admin/sessions?principal_type=STAFF&principal_id=${IDS.kofi}`);
    const table = page.getByRole('table', { name: 'Open sessions' });
    await expect(table).toBeVisible();
    // The rows are drawn before the markup is read: the table is on the page while its rows are still loading, and a look made then has nothing to find (found by the mutation proof of
    // run 5, Stage 5.1: the same check failed in one run and passed in the next, with the same planted field).
    await expect(table.getByRole('row')).toHaveCount(3);

    expect(await page.content()).not.toContain(PLANTED);
  });
});

test.describe('adding a profile', () => {
  test('is done from the keyboard, sends one profile with a key, and puts focus on the news', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/admin/staff/new');
    await page.getByRole('textbox', { name: /Full name/ }).waitFor();

    // Nothing filled in: the first problem takes focus.
    await page.getByRole('button', { name: 'Create profile' }).click();
    await expect(page.getByRole('textbox', { name: /Full name/ })).toBeFocused();
    expect(acts(api)).toHaveLength(0);

    await page.getByRole('textbox', { name: /Full name/ }).fill('Esi Quaye');
    await page.getByRole('textbox', { name: /Work email/ }).fill('esi.quaye@example.test');
    await page.getByRole('combobox', { name: /Role/ }).selectOption({ label: 'Ops Staff' });
    await page.keyboard.press('Enter');

    await expect(page.getByRole('heading', { name: 'Profile created' })).toBeVisible();
    await expect(page.locator('.staff-created')).toBeFocused();
    await expect(
      page.getByText(/Esi Quaye cannot sign in until the profile is approved/),
    ).toBeVisible();
    const [call] = acts(api);
    expect(call?.path).toBe('/api/v1/staff-identities');
    expect(call?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(call?.ifMatch).toBeUndefined();
    expect(call?.body).toEqual({
      work_email: 'esi.quaye@example.test',
      full_name: 'Esi Quaye',
      role_bundle_id: IDS.ops,
      primary_hub_id: IDS.hub,
    });
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // The owner's decision of 25 October 2026: a Platform Admin needs no second person. The stand-in answers as a Platform Admin's session
  // does (it accepts the maker's decision), and the page offers the maker the acts, with a note on who may use them.
  test('lets the maker open the profile they made and approve it, told who may', async ({
    page,
  }) => {
    const { api, watch } = await open(page, '/admin/staff/new');
    await page.getByRole('textbox', { name: /Full name/ }).fill('Esi Quaye');
    await page.getByRole('textbox', { name: /Work email/ }).fill('esi.quaye@example.test');
    await page.getByRole('combobox', { name: /Role/ }).selectOption({ label: 'Ops Staff' });
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Profile created' })).toBeVisible();

    await page.getByRole('link', { name: 'View the profile' }).click();
    await expect(page.getByRole('heading', { name: 'Esi Quaye' })).toBeVisible();
    await expect(
      page.getByText(
        'You created this profile. A Platform Admin can approve or reject a profile they made; anyone else needs a different person to.',
      ),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Approve profile' }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: /^Approve profile$/ })
      .click();

    await expect(
      page.getByText(/Esi Quaye is approved\. A setup link is on its way/),
    ).toBeVisible();
    const approval = acts(api).find((call) => call.path.endsWith('/approve'));
    expect(approval?.body).toEqual({ approved: true });
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });
});

test.describe('ending a session', () => {
  test('asks for a reason, sends no version, and reads the list again', async ({ page }) => {
    const { api } = await open(
      page,
      `/admin/sessions?principal_type=STAFF&principal_id=${IDS.kofi}`,
    );
    await page.getByRole('button', { name: 'End session started 22 Oct, 07:05' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'End this session?' });
    await dialog.getByRole('combobox', { name: 'Reason (required)' }).selectOption('DEVICE_LOST');
    await dialog.getByRole('button', { name: 'End session' }).click();

    await expect(page.getByText('The session has ended.')).toBeVisible();
    await expect(page.getByRole('table', { name: 'Open sessions' }).getByRole('row')).toHaveCount(
      2,
    );
    const [call] = acts(api);
    expect(call?.path).toBe(`/api/v1/auth/sessions/${IDS.other}/revoke`);
    expect(call?.ifMatch).toBeUndefined();
    expect(call?.body).toEqual({ reason_code: 'DEVICE_LOST' });
  });

  // Break caught (the Product Owner's review of 67bc979, finding 2): a list that is cards because its table ran out of room (the box is wide enough for a table, 40rem, and it has more to say than
  // that) was drawn as a table again, to be measured, whenever its rows changed, a face finished loading or its box changed its width, which drew every card again: the card that held focus was gone, so
  // that the question opened from its End session button gave focus back to the document. The cards stay; the End session button that opened the question is the same button when it is answered.
  // The sessions fit a table at 768px on every engine (the test above), so the cards of the fit are made at 900px by giving the table more to say than its box holds; the window is narrowed and widened
  // on that side of the shell's breakpoint (under 768px the sidebar is a sheet and the box is wider, which is a box that grew).
  test('at 900 px, ends a session from a card that the table ran out of room for: the card is not drawn again while the question is open, and focus is never on the document', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 1024 });
    const { api } = await open(
      page,
      `/admin/sessions?principal_type=STAFF&principal_id=${IDS.kofi}`,
    );
    // More to say than its box holds (a longer date, a longer word): the table has no column to give up and is cards.
    await page.addStyleTag({
      content: '.ui-data-table__table th, .ui-data-table__table td { min-width: 16rem; }',
    });
    const region = page.getByRole('region', { name: 'Open sessions' });
    await expectCardsOfTheFit(region);

    const end = page.getByRole('button', { name: 'End session started 22 Oct, 07:05' });
    await markNode(end, 'data-test-opener');
    await end.click();
    const dialog = page.getByRole('alertdialog', { name: 'End this session?' });
    await expect(dialog).toBeVisible();
    await disturbTheFit(page, { narrowBy: 24 });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);

    expect(await stillThere(page, 'data-test-opener')).toBe(1);
    await expect(page.locator('[data-test-opener]')).toBeFocused();

    await page.locator('[data-test-opener]').click();
    await dialog.getByRole('combobox', { name: 'Reason (required)' }).selectOption('DEVICE_LOST');
    await dialog.getByRole('button', { name: 'End session' }).click();
    await expect(page.getByText('The session has ended.')).toBeVisible();
    await expect(region.getByRole('listitem')).toHaveCount(1);
    expect(await focusPlace(page)).not.toBe('document');
    expect(acts(api)).toHaveLength(1);
  });

  // Break caught (the Product Owner's review of ba9a18c, on Windows, where the page's scrollbar takes 17px): the width remembered when a list went to cards was its box's, so that a session ended from
  // a card, which leaves the page shorter, took the scrollbar away, the box grew by its width and was "wider than it was": the table was drawn again to be measured, found no room, and every card was
  // drawn anew, the one that held focus among them. What is remembered is the width the table needed. Chromium is started with its scrollbars drawn (`withScrollbars`), and the re-read of the list is
  // held while focus is put on the card that stays, so that the scrollbar goes after it, not before.
  test('at 900 px with the page’s scrollbar drawn, ends a session from a card: the scrollbar goes with the card, and the card that stays is the same node, with its focus', async ({
    page: provided,
    baseURL,
    browserName,
  }) => {
    await withScrollbars(provided, browserName, baseURL, async (page) => {
      const scrollbar = () =>
        page.evaluate(() => window.innerWidth - document.documentElement.clientWidth);
      await page.setViewportSize({ width: 900, height: 400 });
      await open(page, `/admin/sessions?principal_type=STAFF&principal_id=${IDS.kofi}`);
      // More to say than its box holds, as the test above: the table has no column to give up and is cards, in a box that is wide enough for a table.
      await page.addStyleTag({
        content: '.ui-data-table__table th, .ui-data-table__table td { min-width: 16rem; }',
      });
      const region = page.getByRole('region', { name: 'Open sessions' });
      await expectCardsOfTheFit(region);
      test.skip(
        (await scrollbar()) === 0,
        'this browser draws its scrollbar over the page, and takes no room for it',
      );

      // The list is asked for again after the session has ended: that answer is held until the test lets it go.
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holding = false;
      await page.route(/\/api\/v1\/auth\/sessions\?/, async (route) => {
        if (holding && route.request().method() === 'GET') await held;
        await route.fallback();
      });

      const staying = page.getByRole('button', { name: 'End session started 23 Oct, 08:00' });
      await markNode(staying, 'data-test-staying');
      holding = true;
      await page.getByRole('button', { name: 'End session started 22 Oct, 07:05' }).click();
      const dialog = page.getByRole('alertdialog', { name: 'End this session?' });
      await dialog.getByRole('combobox', { name: 'Reason (required)' }).selectOption('DEVICE_LOST');
      await dialog.getByRole('button', { name: 'End session' }).click();
      await expect(page.getByText('The session has ended.')).toBeVisible();

      // The window is a little shorter than the page as it is now (two cards and the notice): it needs its scrollbar, and one card fewer will not.
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.setViewportSize({ width: 900, height: height - 30 });
      expect(
        await scrollbar(),
        'the page has its scrollbar while both cards are in',
      ).toBeGreaterThan(0);
      await staying.focus();
      await expect(staying).toBeFocused();

      release();
      await expect(region.getByRole('listitem')).toHaveCount(1);
      await frames(page);

      expect(await scrollbar(), 'the scrollbar went with the card').toBe(0);
      expect(await stillThere(page, 'data-test-staying')).toBe(1);
      await expect(page.locator('[data-test-staying]')).toBeFocused();
      await expectCardsOfTheFit(region);
    });
  });
});

test.describe('the trusted browsers (staff-authentication.md section 5.8)', () => {
  // Break caught: a page that exists and that nothing leads to, one that draws a credential it was sent, or a removal that asks for no
  // confirmation or reads the list no more.
  test('the account menu leads to the person’s own browsers, which are removed after a confirmation and are shown with no credential', async ({
    page,
  }) => {
    const { api } = await open(page, '/');
    const account = await openAccountMenu(page);
    await account.getByRole('menuitem', { name: 'Trusted browsers' }).click();
    await expect(page).toHaveURL('/account/trusted-browsers');
    await focusedIs(page, 'Trusted browsers');
    const table = page.getByRole('table', { name: 'Your trusted browsers' });
    await expect(table.getByRole('row')).toHaveCount(3);
    await expect(table).toContainText('This browser');
    // The whole document, attributes included, and not only what a person reads (the security review of run 5, Stage 5.1).
    expect(await page.content()).not.toContain(PLANTED);

    await page.getByRole('button', { name: 'Remove Safari on macOS' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove this browser?' });
    await expect(dialog).toBeVisible();
    expect(api.calls.filter((call) => call.method === 'DELETE')).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Remove browser' }).click();

    await expect(
      page.getByText('The browser is removed. It will ask for a code at its next sign-in.'),
    ).toBeVisible();
    await expect(table.getByRole('row')).toHaveCount(2);
    const [call] = api.calls.filter((each) => each.method === 'DELETE');
    expect(call?.path).toBe(`/api/v1/auth/staff/trusted-browsers/${IDS.other}`);
    expect(call?.ifMatch).toBeUndefined();
    expect(call?.idempotencyKey).toBeUndefined();
    expect(await page.content()).not.toContain(PLANTED);
  });

  test('an administrator removes all of a person’s browsers with a reason, and sees none of their credentials', async ({
    page,
  }) => {
    const { api } = await open(page, `/admin/staff/${IDS.ama}`);
    const section = page.getByRole('region', { name: 'Trusted browsers' });
    // The record page has a side column, so the browsers are a table or, in the narrower main column, cards: what each is called is in both (the width matrix holds which is drawn).
    await expect(section.getByText('Firefox on Linux')).toBeVisible();
    await expect(section.getByText('Edge on Windows')).toBeVisible();
    expect(await page.content()).not.toContain(PLANTED);

    await section.getByRole('button', { name: 'Remove all trusted browsers' }).click();
    const dialog = page.getByRole('alertdialog', { name: /^Remove the trusted browsers of / });
    await dialog.getByRole('combobox', { name: 'Reason (required)' }).selectOption('DEVICE_LOST');
    await dialog.getByRole('button', { name: 'Remove trusted browsers' }).click();

    await expect(page.getByText('2 trusted browsers removed.')).toBeVisible();
    await expect(section.getByText(/has no browser that skips the code/)).toBeVisible();
    const [call] = acts(api).filter((each) => each.path.endsWith('/trusted-browsers/revoke'));
    expect(call?.path).toBe(`/api/v1/ops/staff/${IDS.ama}/trusted-browsers/revoke`);
    expect(call?.ifMatch).toBeUndefined();
    // The act takes an Idempotency-Key (audit G03 of 26 October 2026), which a retry would send again unchanged.
    expect(call?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(call?.body).toEqual({ reason_code: 'DEVICE_LOST' });
  });
});

/** Every screen and state the identity screens have, reached the way a person reaches them. */
const STATES: { name: string; reach: (page: Page) => Promise<void>; setup?: Partial<World> }[] = [
  {
    name: 'the landing',
    reach: async (page) => {
      await open(page, '/');
      await expect(
        page.getByRole('link', { name: 'Staff profiles waiting for approval' }),
      ).toBeVisible();
    },
  },
  {
    name: 'the approval queue',
    reach: async (page) => {
      await open(page, '/admin/staff');
      // A profile is a row of a table or, in a narrow room, a card: the name that links to it is in both.
      await expect(page.getByRole('link', { name: 'Kofi Boateng' })).toBeVisible();
    },
  },
  {
    name: 'an empty queue',
    reach: async (page) => {
      await open(page, '/admin/staff', { identities: [ama({ status: 'ACTIVE' })] });
      await expect(
        page.getByRole('heading', { name: 'Nothing is waiting for approval' }),
      ).toBeVisible();
    },
  },
  {
    name: 'the form to add a profile',
    reach: async (page) => {
      await open(page, '/admin/staff/new');
      await expect(page.getByRole('textbox', { name: /Full name/ })).toBeVisible();
    },
  },
  {
    name: 'the form with problems',
    reach: async (page) => {
      await open(page, '/admin/staff/new');
      await page.getByRole('button', { name: 'Create profile' }).click();
      await expect(page.getByRole('textbox', { name: /Full name/ })).toHaveAttribute(
        'aria-invalid',
        'true',
      );
    },
  },
  {
    name: 'a profile that waits',
    reach: async (page) => {
      await open(page, `/admin/staff/${IDS.kofi}`);
      await expect(page.getByRole('button', { name: 'Approve profile' })).toBeVisible();
    },
  },
  {
    name: 'a profile with the approval dialog open',
    reach: async (page) => {
      await open(page, `/admin/staff/${IDS.kofi}`);
      await page.getByRole('button', { name: 'Reject profile' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Reason (required)' })).toBeVisible();
    },
  },
  {
    name: 'an active profile',
    reach: async (page) => {
      await open(page, `/admin/staff/${IDS.ama}`);
      await expect(page.getByRole('link', { name: 'Reset authenticator' })).toBeVisible();
    },
  },
  {
    name: 'the reset of an authenticator',
    reach: async (page) => {
      await open(page, `/admin/staff/${IDS.ama}/mfa/reset`);
      await expect(page.getByRole('button', { name: 'Reset authenticator' })).toBeVisible();
    },
  },
  {
    name: 'a reset that is done',
    reach: async (page) => {
      await open(page, `/admin/staff/${IDS.ama}/mfa/reset`);
      await page.getByRole('button', { name: 'Reset authenticator' }).click();
      await page.getByRole('combobox', { name: 'Reason (required)' }).selectOption('PHONE_LOST');
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Reset authenticator' })
        .click();
      await expect(page.getByRole('heading', { name: 'Authenticator reset' })).toBeVisible();
    },
  },
  {
    name: 'the sessions of a person',
    reach: async (page) => {
      await open(page, `/admin/sessions?principal_type=STAFF&principal_id=${IDS.kofi}`);
      // A session is a row of a table or, in a narrow room, a card: the act that ends it is in both.
      await expect(
        page.getByRole('button', { name: 'End session started 22 Oct, 07:05' }),
      ).toBeVisible();
    },
  },
  {
    name: 'the sessions page opened without a person',
    reach: async (page) => {
      await open(page, '/admin/sessions');
      await expect(page.getByRole('heading', { name: 'Choose a person first' })).toBeVisible();
    },
  },
  {
    name: 'the trusted browsers of the person',
    reach: async (page) => {
      await open(page, '/account/trusted-browsers');
      // A table from 40rem of the page card's box up (the menu is a rail from 768 px, so a box of 768 px is a table) and cards under it (the Product Owner, 10 November 2026): which one is
      // drawn follows the width, and the matrix says which, so that a table at 320 px or cards at 1280 px is a failure and not a pass by either.
      const width = page.viewportSize()?.width ?? 0;
      const name = 'Your trusted browsers';
      if (width >= 768) {
        await expect(page.getByRole('table', { name })).toBeVisible();
        await expect(page.getByRole('list', { name })).toHaveCount(0);
      } else {
        await expect(page.getByRole('list', { name })).toBeVisible();
        await expect(page.getByRole('table', { name })).toHaveCount(0);
      }
    },
  },
  {
    name: 'the trusted browsers of a person on their profile',
    reach: async (page) => {
      await open(page, `/admin/staff/${IDS.ama}`);
      // A browser is a row of a table or, in a narrow room, a card: what it is called is in both.
      await expect(
        page.getByRole('region', { name: 'Trusted browsers' }).getByText('Firefox on Linux'),
      ).toBeVisible();
    },
  },
  {
    name: 'a profile that is not there',
    reach: async (page) => {
      await open(page, '/admin/staff/00000000-0000-4000-8000-000000000000');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Profile not found' }),
      ).toBeVisible();
    },
  },
  // A person's standing (SLICE-009, Milestone C): the *Standing* panel in each of its states, and each dialog, one scan for each at each width (one scan per test).
  {
    name: 'the Standing panel of an active person, with its acts',
    reach: async (page) => {
      await open(page, KOFI, { permissions: SENIOR, identities: [working()] });
      await expect(
        standingPanel(page).getByRole('button', { name: 'Suspend staff member' }),
      ).toBeVisible();
    },
  },
  {
    name: 'the Standing panel of a suspended person, with its acts',
    reach: async (page) => {
      await open(page, KOFI, {
        permissions: SENIOR,
        identities: [working({ status: 'SUSPENDED' })],
      });
      await expect(
        standingPanel(page).getByRole('button', { name: 'Reactivate staff member' }),
      ).toBeVisible();
    },
  },
  {
    name: 'the Standing panel of a person who has left, with no act',
    reach: async (page) => {
      await open(page, KOFI, {
        permissions: SENIOR,
        identities: [working({ status: 'OFFBOARDED' })],
      });
      await expect(standingPanel(page).getByText('Offboarded', { exact: true })).toBeVisible();
      await expect(standingPanel(page).getByRole('button')).toHaveCount(0);
    },
  },
  {
    name: 'the Standing panel of the signed-in person’s own account, with its line and no act',
    reach: async (page) => {
      await open(page, OWN, { permissions: SENIOR, identities: [me()] });
      await expect(
        standingPanel(page).getByText('You can’t suspend or offboard your own account.'),
      ).toBeVisible();
      await expect(standingPanel(page).getByRole('button')).toHaveCount(0);
    },
  },
  {
    name: 'the suspension dialog with its fields marked',
    reach: async (page) => {
      await open(page, KOFI, { permissions: SENIOR, identities: [working()] });
      await standingPanel(page).getByRole('button', { name: 'Suspend staff member' }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Suspend Kofi Boateng?' });
      await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();
      await expect(dialog.getByText('Choose the grounds of the suspension.')).toBeVisible();
      await expect(dialog.getByText('Say why this person is suspended.')).toBeVisible();
    },
  },
  {
    name: 'the reactivation dialog',
    reach: async (page) => {
      await open(page, KOFI, {
        permissions: SENIOR,
        identities: [working({ status: 'SUSPENDED' })],
      });
      await standingPanel(page).getByRole('button', { name: 'Reactivate staff member' }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Reactivate Kofi Boateng?' });
      await expect(dialog.getByText(/It does not sign them in/)).toBeVisible();
    },
  },
  {
    name: 'the offboarding dialog',
    reach: async (page) => {
      await open(page, KOFI, { permissions: SENIOR, identities: [working()] });
      await standingPanel(page).getByRole('button', { name: 'Offboard staff member' }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Offboard Kofi Boateng?' });
      await expect(dialog.getByText(/Offboarding cannot be undone/)).toBeVisible();
    },
  },
  {
    name: 'an offboarding that the platform refuses, in its dialog',
    reach: async (page) => {
      await open(page, KOFI, {
        permissions: SENIOR,
        identities: [working()],
        refuseNext: {
          status: 409,
          code: 'STATE_CONFLICT',
          rule: 'bootstrap_successor_no_sign_in',
        },
      });
      await standingPanel(page).getByRole('button', { name: 'Offboard staff member' }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Offboard Kofi Boateng?' });
      await dialog.getByRole('textbox', { name: /Reason/ }).fill('Left the company');
      await dialog.getByRole('button', { name: 'Offboard', exact: true }).click();
      await expect(
        dialog.getByText(/Retiring a bootstrap administrator needs two other administrators/),
      ).toBeVisible();
    },
  },
  {
    name: 'a profile that changed under an act, with the banner and its Reload',
    reach: async (page) => {
      const { api } = await open(page, KOFI, { permissions: SENIOR, identities: [working()] });
      await expect(
        standingPanel(page).getByRole('button', { name: 'Suspend staff member' }),
      ).toBeVisible();
      // Another officer changed the profile after this one read it.
      const found = api.world.identities.find((each) => each.id === IDS.kofi);
      if (found === undefined) throw new Error('The stand-in has no Kofi');
      found.version += 1;
      await standingPanel(page).getByRole('button', { name: 'Suspend staff member' }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Suspend Kofi Boateng?' });
      await dialog.getByRole('combobox', { name: /Grounds/ }).selectOption('SAFETY_VIOLATION');
      await dialog.getByRole('textbox', { name: /Reason/ }).fill('No helmet');
      await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();
      await expect(dialog.getByText(CHANGED)).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(page.getByText(CHANGED)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeVisible();
    },
  },
  // A person's authority (SLICE-009, Milestone D): the *Authority* panel in each of its states, and each dialog, one scan for each at each width.
  {
    name: 'the Authority panel with a change awaiting a decision and its history',
    reach: async (page) => {
      await open(page, KOFI, {
        permissions: ROLE_OFFICER,
        identities: [working()],
        bundleChanges: [
          openChange(),
          openChange({
            id: 'e1000000-0000-4000-8000-000000000009',
            state: 'REJECTED',
            approved_by: IDS.me,
            approved_by_name: 'Synthetic Officer',
            proposed_at: '2026-11-20T08:00:00.000Z',
            decided_at: '2026-11-21T10:15:00.000Z',
          }),
        ],
      });
      await expect(
        authorityPanel(page).getByRole('button', { name: 'Approve change' }),
      ).toBeVisible();
    },
  },
  {
    name: 'the Authority panel of a person with no change yet, with its proposal',
    reach: async (page) => {
      await open(page, KOFI, { permissions: ROLE_OFFICER, identities: [working()] });
      await expect(
        authorityPanel(page).getByText('No change of role has been proposed for Kofi Boateng.'),
      ).toBeVisible();
    },
  },
  {
    name: 'the Authority panel of the signed-in person’s own account, with its line and no act',
    reach: async (page) => {
      await open(page, OWN, { permissions: ROLE_OFFICER, identities: [me()] });
      await expect(
        authorityPanel(page).getByText('You can’t propose or decide a change to your own role.'),
      ).toBeVisible();
    },
  },
  {
    name: 'the proposal dialog with its fields marked',
    reach: async (page) => {
      await open(page, KOFI, { permissions: ROLE_OFFICER, identities: [working()] });
      await authorityPanel(page).getByRole('button', { name: 'Propose a new role' }).click();
      const dialog = page.getByRole('alertdialog', {
        name: 'Propose a new role for Kofi Boateng?',
      });
      await expect(dialog.getByRole('combobox', { name: /Reason/ })).toBeVisible();
      await dialog.getByRole('button', { name: 'Propose change' }).click();
      await expect(dialog.getByText('Choose the new role.')).toBeVisible();
    },
  },
  {
    name: 'the approval dialog of a change of role',
    reach: async (page) => {
      await open(page, KOFI, {
        permissions: ROLE_OFFICER,
        identities: [working()],
        bundleChanges: [openChange()],
      });
      await authorityPanel(page).getByRole('button', { name: 'Approve change' }).click();
      const dialog = page.getByRole('alertdialog', {
        name: 'Approve the change of role for Kofi Boateng?',
      });
      await expect(dialog.getByText(/is signed out of every session/)).toBeVisible();
    },
  },
  {
    name: 'a change of role that moved under a decision, with the banner and its Reload',
    reach: async (page) => {
      const { api } = await open(page, KOFI, {
        permissions: ROLE_OFFICER,
        identities: [working()],
        bundleChanges: [openChange()],
      });
      await authorityPanel(page).getByRole('button', { name: 'Refuse change' }).click();
      // Another officer decided the change after this one read it.
      const [change] = api.world.bundleChanges;
      if (change === undefined) throw new Error('The stand-in has no change');
      change.state = 'APPROVED';
      change.approved_by = IDS.maker;
      change.approved_by_name = 'Abena Owusu';
      change.decided_at = '2026-12-05T09:00:00.000Z';
      const dialog = page.getByRole('alertdialog', {
        name: 'Refuse the change of role for Kofi Boateng?',
      });
      await dialog.getByRole('button', { name: 'Refuse change' }).click();
      await expect(dialog.getByText(CHANGED)).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeVisible();
    },
  },
  // D-09-22: the link to a first authenticator, from the profile of a person who may be sent it to the act's own page and its outcome.
  {
    name: 'a profile that may be sent the link to a first authenticator',
    reach: async (page) => {
      await open(page, KOFI, { identities: [mayBeSentALink()] });
      await expect(page.getByRole('link', { name: 'Send authenticator link' })).toBeVisible();
    },
  },
  {
    name: 'the link to a first authenticator with its question open',
    reach: async (page) => {
      await open(page, `${KOFI}/mfa/enrol`, { identities: [mayBeSentALink()] });
      await page.getByRole('button', { name: 'Send link' }).click();
      await expect(
        page.getByRole('alertdialog').getByRole('combobox', { name: 'Reason (required)' }),
      ).toBeVisible();
    },
  },
  {
    name: 'a link to a first authenticator that is sent',
    reach: async (page) => {
      await open(page, `${KOFI}/mfa/enrol`, { identities: [mayBeSentALink()] });
      await sendTheLink(page);
      await expect(page.getByRole('heading', { name: 'Link sent' })).toBeVisible();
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
        // The shell is around the screen, in the form its width gives it: the top bar always, and the sidebar docked at the side from 768 px, and on a
        // narrow screen behind the bar's button, out of the document until it is opened. (By layout, not by role: a modal dialog makes the rest of the
        // page inert.)
        await expectShellAround(page, width);
      });
    }
  }
});

/*
 * A person's standing (SLICE-009, Milestone C, S9.24): the *Standing* panel on the record and its three acts, against the stand-in's suspension, reactivation and offboarding. The words were approved on 6 December 2026
 * (D-09-17); the labels here are the screens' own, so that a change of a word is a change of this file too. The axe scans of its states are in `STATES` above, one test for each state at each width.
 */
test.describe('staff standing', () => {
  const standingActs = (api: StaffApi) =>
    acts(api).filter((call) => /\/(suspend|reactivate|offboard)$/.test(call.path));
  const identityNamed = (api: StaffApi, id: string) => {
    const found = api.world.identities.find((each) => each.id === id);
    if (found === undefined) throw new Error(`The stand-in has no profile ${id}`);
    return found;
  };
  /** The reads of the profile of Kofi: the page reads it once, and every answer of an act is written into it. */
  const readsOfKofi = (api: StaffApi) =>
    api.calls.filter((call) => call.method === 'GET' && call.path.endsWith(IDS.kofi));
  /** Presses an act of the panel and gives the dialog it opens. */
  async function begin(page: Page, button: string, title: string) {
    await standingPanel(page).getByRole('button', { name: button }).click();
    const dialog = page.getByRole('alertdialog', { name: title });
    await expect(dialog).toBeVisible();
    return dialog;
  }
  const SUSPEND = 'Suspend staff member';
  const REACTIVATE = 'Reactivate staff member';
  const OFFBOARD = 'Offboard staff member';
  const LAST_ADMINISTRATOR =
    'This is the last administrator who can sign in. Another administrator must be able to sign in before this account is suspended or offboarded.';
  const ACT_ON_ONESELF = 'You can’t do this to your own account.';
  const RETIRING = 'Retiring a bootstrap administrator needs two other administrators';

  // Break caught (surfaces/ops-portal.md, the staff record): a status told only by the header's badge, an act offered to a reader who holds none of the three keys, or a line that tells such a reader what is withheld.
  test('the panel tells a reader who holds none of the three keys the status in words and what it does and does not change, and offers no act and no line', async ({
    page,
  }) => {
    const { api, watch } = await open(page, KOFI, { identities: [working()] });

    const panel = standingPanel(page);
    await expect(panel.getByText('Active', { exact: true })).toBeVisible();
    await expect(
      panel.getByText(/Suspending or offboarding an active person signs them out everywhere/),
    ).toBeVisible();
    await expect(panel.getByRole('button')).toHaveCount(0);
    await expect(panel.locator('.staff-standing__own')).toHaveCount(0);
    expect(await page.content()).not.toContain(PLANTED);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (the session lists keys, and a screen names none): an act offered from a status it does not start from, or one left out where it applies.
  for (const [status, names] of [
    ['PENDING_APPROVAL', []],
    ['ACTIVE', [SUSPEND, OFFBOARD]],
    ['SUSPENDED', [REACTIVATE, OFFBOARD]],
    ['REJECTED', []],
    ['OFFBOARDED', []],
  ] as const) {
    test(`a holder of the three keys is offered ${names.length === 0 ? 'no act' : names.join(' and ')} for a person who is ${status}`, async ({
      page,
    }) => {
      await open(page, KOFI, { permissions: SENIOR, identities: [working({ status })] });
      await expect(standingPanel(page)).toBeVisible();
      if (names.length === 0) await expect(standingPanel(page).getByRole('button')).toHaveCount(0);
      else await expect(standingPanel(page).getByRole('button')).toHaveText([...names]);
    });
  }

  // Break caught (D-09-07): an act offered to a session that holds one key but not another, or the suspension offered with the key of another act.
  test('a session that holds only the key of the suspension is offered the suspension and nothing else of the three', async ({
    page,
  }) => {
    await open(page, KOFI, {
      permissions: [...EVERYTHING, 'staff.suspension.create'],
      identities: [working()],
    });
    await expect(standingPanel(page).getByRole('button')).toHaveText([SUSPEND]);
  });

  // Break caught: a suspension sent with a key, without the grounds, on another version than the one read, or told as more than it did; the acts that follow it not following it.
  test('an officer suspends an active person with the grounds and a reason: the version read is sent, no key is, and the panel and the header say what was done', async ({
    page,
  }) => {
    const { api, watch } = await open(page, KOFI, { permissions: SENIOR, identities: [working()] });

    const dialog = await begin(page, SUSPEND, 'Suspend Kofi Boateng?');
    await expect(dialog).toContainText('It keeps their password and authenticator');
    await expect(dialog).toContainText('they cannot sign in until it is lifted');
    await dialog.getByRole('combobox', { name: /Grounds/ }).selectOption('SECURITY_BREACH');
    await dialog
      .getByRole('textbox', { name: /Reason/ })
      .fill('Shared a password with a colleague');
    await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();

    await expect(
      page.getByText(
        'Kofi Boateng is suspended. They are signed out everywhere and the browsers they trust have ended; their password and authenticator are kept.',
      ),
    ).toBeVisible();
    await expect(page.locator('.staff-standing__notice')).toBeFocused();
    const [request] = standingActs(api);
    expect(request?.path).toBe(`/api/v1/staff-identities/${IDS.kofi}/suspend`);
    expect(request?.ifMatch).toBe('"v1"');
    expect(request?.idempotencyKey).toBeUndefined();
    expect(request?.body).toEqual({
      grounds: 'SECURITY_BREACH',
      reason: 'Shared a password with a colleague',
    });
    expect(identityNamed(api, IDS.kofi).status).toBe('SUSPENDED');
    // The panel and the header are the answer's, and the acts that follow a suspension are the ones that undo or end it.
    await expect(page.locator('.ui-status-badge', { hasText: 'Suspended' })).toBeVisible();
    await expect(standingPanel(page).getByRole('button')).toHaveText([REACTIVATE, OFFBOARD]);
    // No grounds and no reason are drawn: the record carries none, and the audit holds them.
    await expect(standingPanel(page)).not.toContainText(/Shared a password|Security breach/);
    expect(await page.content()).not.toContain(PLANTED);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: a reactivation that is told as signing the person in, sent with grounds, or that leaves the person suspended on the page.
  test('an officer reactivates a suspended person with a reason: the person is active, and nobody is signed in', async ({
    page,
  }) => {
    const { api } = await open(page, KOFI, {
      permissions: SENIOR,
      identities: [working({ status: 'SUSPENDED' })],
    });
    const panel = standingPanel(page);
    await expect(
      panel.getByText(/A suspended person is signed out and cannot sign in/),
    ).toBeVisible();

    const dialog = await begin(page, REACTIVATE, 'Reactivate Kofi Boateng?');
    await expect(dialog).toContainText('It does not sign them in');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Retrained and back on the rota');
    await dialog.getByRole('button', { name: 'Reactivate', exact: true }).click();

    await expect(
      page.getByText('Kofi Boateng is active again. This signs nobody in: they sign in afresh.'),
    ).toBeVisible();
    const [request] = standingActs(api);
    expect(request?.path).toBe(`/api/v1/staff-identities/${IDS.kofi}/reactivate`);
    expect(request?.ifMatch).toBe('"v1"');
    expect(request?.idempotencyKey).toBeUndefined();
    expect(request?.body).toEqual({ reason: 'Retrained and back on the rota' });
    expect(identityNamed(api, IDS.kofi).status).toBe('ACTIVE');
    await expect(page.locator('.ui-status-badge', { hasText: 'Active' })).toBeVisible();
    await expect(panel.getByRole('button')).toHaveText([SUSPEND, OFFBOARD]);
  });

  // Break caught: an offboarding that names a second approver it does not have, forgets what cannot be undone, or offers an act to a person who has left.
  test('an officer offboards a person: it says what cannot be undone, names no second approver, and offers no act after', async ({
    page,
  }) => {
    const { api, watch } = await open(page, KOFI, { permissions: SENIOR, identities: [working()] });

    const dialog = await begin(page, OFFBOARD, 'Offboard Kofi Boateng?');
    await expect(dialog).toContainText('Offboarding cannot be undone.');
    await expect(dialog).toContainText('Every session and trusted browser of the person ends');
    await expect(dialog).toContainText(
      'every recovery link and setup link they were sent stops working',
    );
    await expect(dialog).toContainText('Nothing is deleted');
    await expect(dialog).not.toContainText(/approv|second|another officer/i);
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Left the company');
    await dialog.getByRole('button', { name: 'Offboard', exact: true }).click();

    await expect(
      page.getByText(
        'Kofi Boateng is offboarded, for good. Every session and trusted browser has ended, and every recovery link and setup link is dead. Nothing was deleted.',
      ),
    ).toBeVisible();
    const [request] = standingActs(api);
    expect(request?.path).toBe(`/api/v1/staff-identities/${IDS.kofi}/offboard`);
    expect(request?.ifMatch).toBe('"v1"');
    expect(request?.idempotencyKey).toBeUndefined();
    expect(request?.body).toEqual({ reason: 'Left the company' });
    expect(identityNamed(api, IDS.kofi).status).toBe('OFFBOARDED');
    await expect(page.locator('.ui-status-badge', { hasText: 'Offboarded' })).toBeVisible();
    await expect(page.getByText('This profile is closed and cannot be used.')).toBeVisible();
    await expect(standingPanel(page).getByRole('button')).toHaveCount(0);
    expect(await page.content()).not.toContain(PLANTED);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught: the next act taking the version of the first read and not the one the last answer gave, so that a second act by the same officer is refused as a conflict.
  test('each act takes the version the last answer gave: suspend, reactivate and offboard in one visit are sent on v1, v2 and v3, and the profile is read once', async ({
    page,
  }) => {
    const { api } = await open(page, KOFI, { permissions: SENIOR, identities: [working()] });

    let dialog = await begin(page, SUSPEND, 'Suspend Kofi Boateng?');
    await dialog.getByRole('combobox', { name: /Grounds/ }).selectOption('SAFETY_VIOLATION');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('No helmet');
    await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();
    await expect(page.getByText(/^Kofi Boateng is suspended\./)).toBeVisible();

    dialog = await begin(page, REACTIVATE, 'Reactivate Kofi Boateng?');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Retrained');
    await dialog.getByRole('button', { name: 'Reactivate', exact: true }).click();
    await expect(page.getByText(/^Kofi Boateng is active again\./)).toBeVisible();

    dialog = await begin(page, OFFBOARD, 'Offboard Kofi Boateng?');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Left the company');
    await dialog.getByRole('button', { name: 'Offboard', exact: true }).click();
    await expect(page.getByText(/^Kofi Boateng is offboarded, for good\./)).toBeVisible();

    expect(standingActs(api).map((call) => call.ifMatch)).toEqual(['"v1"', '"v2"', '"v3"']);
    expect(identityNamed(api, IDS.kofi).status).toBe('OFFBOARDED');
    expect(readsOfKofi(api)).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
  });

  // Break caught (D-09-08, `act_on_oneself`): an act offered on one's own account, which the server refuses after the officer has written a reason for it.
  test('no act is offered on the signed-in person’s own account, and one line says why', async ({
    page,
  }) => {
    const { api, watch } = await open(page, OWN, { permissions: SENIOR, identities: [me()] });

    const panel = standingPanel(page);
    await expect(panel.getByText('You can’t suspend or offboard your own account.')).toBeVisible();
    await expect(panel.getByRole('button')).toHaveCount(0);
    await expect(panel.locator('.staff-standing__own')).toHaveCount(1);
    expect(standingActs(api)).toEqual([]);
    expect(await page.content()).not.toContain(PLANTED);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (D-09-08): a refusal of the platform told as a stale version, so that the officer is sent to reload a profile that did not change, or the banner raised and the words lost for it.
  for (const [button, title, confirm, rule, words] of [
    [SUSPEND, 'Suspend Kofi Boateng?', 'Suspend', 'act_on_oneself', ACT_ON_ONESELF],
    [SUSPEND, 'Suspend Kofi Boateng?', 'Suspend', 'last_platform_admin', LAST_ADMINISTRATOR],
    [OFFBOARD, 'Offboard Kofi Boateng?', 'Offboard', 'act_on_oneself', ACT_ON_ONESELF],
    [OFFBOARD, 'Offboard Kofi Boateng?', 'Offboard', 'last_platform_admin', LAST_ADMINISTRATOR],
    [
      OFFBOARD,
      'Offboard Kofi Boateng?',
      'Offboard',
      'bootstrap_successor_not_approved',
      `${RETIRING} made through the normal approval and approved. Nothing was changed.`,
    ],
    [
      OFFBOARD,
      'Offboard Kofi Boateng?',
      'Offboard',
      'bootstrap_successor_no_credential',
      `${RETIRING} who have set their password. Nothing was changed.`,
    ],
    [
      OFFBOARD,
      'Offboard Kofi Boateng?',
      'Offboard',
      'bootstrap_successor_no_active_factor',
      `${RETIRING} who have set up their authenticator. Nothing was changed.`,
    ],
    [
      OFFBOARD,
      'Offboard Kofi Boateng?',
      'Offboard',
      'bootstrap_successor_not_ready',
      `${RETIRING} who are active and able to sign in now. Nothing was changed.`,
    ],
    [
      OFFBOARD,
      'Offboard Kofi Boateng?',
      'Offboard',
      'bootstrap_successor_no_sign_in',
      `${RETIRING} who have signed in with their current password and authenticator. Nothing was changed.`,
    ],
  ] as const) {
    test(`${confirm}: a refusal of the platform by the rule ${rule} is told in the dialog by its words and changes nothing on the page`, async ({
      page,
    }) => {
      const { api } = await open(page, KOFI, {
        permissions: SENIOR,
        identities: [working()],
        refuseNext: { status: 409, code: 'STATE_CONFLICT', rule },
      });
      const dialog = await begin(page, button, title);
      if (button === SUSPEND) {
        await dialog.getByRole('combobox', { name: /Grounds/ }).selectOption('SAFETY_VIOLATION');
      }
      await dialog.getByRole('textbox', { name: /Reason/ }).fill('Shared a password');
      await dialog.getByRole('button', { name: confirm, exact: true }).click();

      await expect(dialog.getByText(words)).toBeVisible();
      await expect(dialog).not.toContainText(
        /Diagnostic text|Senior Ops|Ops Staff|Platform Admin|staff\./,
      );
      await expect(dialog).not.toContainText(rule);
      // The profile did not change, so the words stay in the dialog and the page is not told it is out of date.
      await expect(dialog.getByRole('textbox', { name: /Reason/ })).toHaveValue(
        'Shared a password',
      );
      await expect(page.getByText(CHANGED)).toHaveCount(0);
      expect(identityNamed(api, IDS.kofi).status).toBe('ACTIVE');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(standingPanel(page).getByRole('button')).toHaveText([SUSPEND, OFFBOARD]);
    });
  }

  // Break caught (surfaces/ops-portal.md, the staff record): the refusals of authority told as one, with a diagnostic, a role or a key.
  for (const [code, words] of [
    ['PERMISSION_DENIED', 'Your account can’t do this.'],
    [
      'INSUFFICIENT_AUTHORITY',
      'This person holds a role that needs a higher authority than yours to suspend them.',
    ],
    ['HUB_SCOPE_VIOLATION', 'This profile belongs to a hub your account does not work in.'],
  ] as const) {
    test(`a refusal as ${code} is told in plain words and the dialog stays`, async ({ page }) => {
      const { api } = await open(page, KOFI, {
        permissions: SENIOR,
        identities: [working()],
        refuseNext: { status: 403, code },
      });
      const dialog = await begin(page, SUSPEND, 'Suspend Kofi Boateng?');
      await dialog.getByRole('combobox', { name: /Grounds/ }).selectOption('SECURITY_BREACH');
      await dialog.getByRole('textbox', { name: /Reason/ }).fill('Shared a password');
      await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();

      await expect(dialog.getByText(words)).toBeVisible();
      await expect(dialog).not.toContainText(
        /Diagnostic text|Senior Ops|Ops Staff|Platform Admin|staff\./,
      );
      await expect(dialog.getByRole('textbox', { name: /Reason/ })).toHaveValue(
        'Shared a password',
      );
      await expect(page.getByText(CHANGED)).toHaveCount(0);
      expect(identityNamed(api, IDS.kofi).status).toBe('ACTIVE');
    });
  }

  // Break caught: an act sent by a session whose key was withdrawn since the page was read, which the server refuses and the page tells without a role or a key.
  test('a session whose key was withdrawn meanwhile is refused in plain words', async ({
    page,
  }) => {
    const { api } = await open(page, KOFI, { permissions: SENIOR, identities: [working()] });
    const dialog = await begin(page, OFFBOARD, 'Offboard Kofi Boateng?');
    api.world.permissions = EVERYTHING;
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Left the company');
    await dialog.getByRole('button', { name: 'Offboard', exact: true }).click();

    await expect(dialog.getByText('Your account can’t do this.')).toBeVisible();
    expect(identityNamed(api, IDS.kofi).status).toBe('ACTIVE');
  });

  // Break caught: a request that leaves the browser with the grounds or the reason missing, so that a refusal is learned from the server after a round trip.
  test('the grounds and the reason are asked for at their fields before anything is sent, and focus goes to the first', async ({
    page,
  }) => {
    const { api } = await open(page, KOFI, { permissions: SENIOR, identities: [working()] });
    const dialog = await begin(page, SUSPEND, 'Suspend Kofi Boateng?');

    await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();

    await expect(dialog.getByText('Choose the grounds of the suspension.')).toBeVisible();
    await expect(dialog.getByText('Say why this person is suspended.')).toBeVisible();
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
    const { api } = await open(page, KOFI, { permissions: SENIOR, identities: [working()] });
    const dialog = await begin(page, OFFBOARD, 'Offboard Kofi Boateng?');
    const reason = dialog.getByRole('textbox', { name: /Reason/ });
    await reason.fill('Write to ama@example.test about it');
    await dialog.getByRole('button', { name: 'Offboard', exact: true }).click();

    await expect(reason).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByText(/The reason was not accepted\./).first()).toBeVisible();
    await expect(reason).toHaveValue('Write to ama@example.test about it');
    expect(identityNamed(api, IDS.kofi).status).toBe('ACTIVE');
  });

  // Break caught (surfaces/ops-portal.md, `stale/conflict`): an act kept after another officer changed the profile, so that it is sent again on what was not read again, or the words typed lost with it.
  test('a profile that changed under the officer is told with Reload, the choice is cleared and the words are kept', async ({
    page,
  }) => {
    const { api } = await open(page, KOFI, { permissions: SENIOR, identities: [working()] });
    const panel = standingPanel(page);
    await expect(panel.getByRole('button', { name: SUSPEND })).toBeVisible();
    // Another officer changed the profile after this one read it: its version moved.
    identityNamed(api, IDS.kofi).version += 1;

    const dialog = await begin(page, SUSPEND, 'Suspend Kofi Boateng?');
    await dialog.getByRole('combobox', { name: /Grounds/ }).selectOption('SECURITY_BREACH');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Shared a password');
    await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();
    await expect(dialog.getByText(CHANGED)).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    // The record says so too, in a banner with Reload; nothing is offered on what was not read again, and the stale version was sent once.
    await expect(page.getByText(CHANGED)).toBeVisible();
    await expect(panel.getByRole('button')).toHaveCount(0);
    expect(standingActs(api)).toHaveLength(1);
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(page.getByText(CHANGED)).toHaveCount(0);

    const again = await begin(page, SUSPEND, 'Suspend Kofi Boateng?');
    await expect(again.getByRole('combobox', { name: /Grounds/ })).toHaveValue('');
    await expect(again.getByRole('textbox', { name: /Reason/ })).toHaveValue('Shared a password');
    await again.getByRole('combobox', { name: /Grounds/ }).selectOption('SECURITY_BREACH');
    await again.getByRole('button', { name: 'Suspend', exact: true }).click();
    await expect(page.getByText(/^Kofi Boateng is suspended\./)).toBeVisible();
    // The second send carries the version read after the reload.
    expect(standingActs(api)[1]?.ifMatch).toBe('"v2"');
  });

  // Break caught: an answer that never arrived told as a refusal, or with a retry for an act that takes no key (sent again after it was done it would meet a record that has moved).
  test('a lost answer says it is not known whether the act was done, offers the record and no retry', async ({
    page,
  }) => {
    const { api } = await open(page, KOFI, {
      permissions: SENIOR,
      identities: [working()],
      dropNext: true,
    });
    const dialog = await begin(page, OFFBOARD, 'Offboard Kofi Boateng?');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Left the company');
    await dialog.getByRole('button', { name: 'Offboard', exact: true }).click();

    await expect(dialog).toContainText('We could not confirm whether this was done.');
    await expect(dialog.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Check the record' }).click();

    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    // The connection was lost before the act reached the stand-in: nothing was recorded, and the record was read again.
    expect(identityNamed(api, IDS.kofi).status).toBe('ACTIVE');
    await expect.poll(() => readsOfKofi(api).length).toBe(2);
  });

  // Break caught: a staff list that still says the person is active once the officer goes back to it.
  test('the staff list shows the person in the standing the act gave once the officer goes back to it', async ({
    page,
  }) => {
    await open(page, KOFI, {
      permissions: SENIOR,
      identities: [working(), ama({ status: 'ACTIVE' })],
    });
    const dialog = await begin(page, SUSPEND, 'Suspend Kofi Boateng?');
    await dialog.getByRole('combobox', { name: /Grounds/ }).selectOption('SAFETY_VIOLATION');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('No helmet');
    await dialog.getByRole('button', { name: 'Suspend', exact: true }).click();
    await expect(page.getByText(/^Kofi Boateng is suspended\./)).toBeVisible();

    await page.getByRole('link', { name: 'Back to staff' }).click();
    await page.getByRole('tab', { name: /Suspended/ }).click();
    await expect(page.getByRole('link', { name: 'Kofi Boateng' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Ama Mensah' })).toHaveCount(0);
  });

  // Break caught: an act a keyboard cannot reach, a dialog that does not take focus, or one that does not give it back to the act that opened it.
  test('the acts are reached by Tab in the order of the panel, and the dialog gives focus back to the act that opened it', async ({
    page,
  }) => {
    await open(page, KOFI, { permissions: SENIOR, identities: [working()] });
    await expect(standingPanel(page).getByRole('button', { name: OFFBOARD })).toBeVisible();

    const names = await reachableNames(page, false);
    expect(names.indexOf(SUSPEND)).toBeGreaterThanOrEqual(0);
    expect(names.indexOf(SUSPEND)).toBeLessThan(names.indexOf(OFFBOARD));

    const suspend = standingPanel(page).getByRole('button', { name: SUSPEND });
    await suspend.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('alertdialog', { name: 'Suspend Kofi Boateng?' });
    await expect(dialog).toBeVisible();
    expect(await focusPlace(page)).toBe('dialog');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(suspend).toBeFocused();
  });
});

/*
 * A person's authority (SLICE-009, Milestone D, S9.29): the *Authority* panel on the record, its proposal and its decision, against the stand-in's history, proposal and decision (which plant a note
 * in every change, which no real answer carries). The words were approved on 6 December 2026 (D-09-17). The axe scans of its states are in `STATES` above.
 */
test.describe('staff authority', () => {
  const roleActs = (api: StaffApi) =>
    acts(api).filter((call) => /\/bundle(\/approve)?$/.test(call.path));
  const historyReads = (api: StaffApi) =>
    api.calls.filter((call) => call.method === 'GET' && call.path.endsWith('/bundle-changes'));
  const PROPOSE = 'Propose a new role';
  const APPROVE = 'Approve change';
  const REFUSE = 'Refuse change';
  const PROPOSAL = 'Propose a new role for Kofi Boateng?';
  const APPROVAL = 'Approve the change of role for Kofi Boateng?';

  // Break caught (AC-STAFFADM-16/17): a proposal sent with a key, with the bundle it changes from, or on another version than the one read; or told as a change made.
  test('an officer proposes a new role: the version read is sent, no key and no origin, and the change then awaits a decision', async ({
    page,
  }) => {
    const { api, watch } = await open(page, KOFI, {
      permissions: ROLE_OFFICER,
      identities: [working()],
    });
    const panel = authorityPanel(page);
    await expect(
      panel.getByText('No change of role has been proposed for Kofi Boateng.'),
    ).toBeVisible();

    await panel.getByRole('button', { name: PROPOSE }).click();
    const dialog = page.getByRole('alertdialog', { name: PROPOSAL });
    await expect(dialog).toContainText('Proposing changes nothing yet');
    await dialog.getByRole('combobox', { name: /New role/ }).selectOption(IDS.senior);
    await dialog.getByRole('combobox', { name: /Reason/ }).selectOption('ROLE_CHANGE');
    await dialog.getByRole('textbox', { name: /Note/ }).fill('Runs the morning shift');
    await dialog.getByRole('button', { name: 'Propose change' }).click();

    await expect(
      page.getByText(
        'A change of role to Senior Ops is proposed for Kofi Boateng. Nothing changes until it is approved.',
      ),
    ).toBeVisible();
    await expect(page.locator('.staff-authority__notice')).toBeFocused();
    const [request] = roleActs(api);
    expect(request?.path).toBe(`/api/v1/staff-identities/${IDS.kofi}/bundle`);
    expect(request?.ifMatch).toBe('"v1"');
    expect(request?.idempotencyKey).toBeUndefined();
    expect(request?.body).toEqual({
      to_role_bundle_id: IDS.senior,
      reason_code: 'ROLE_CHANGE',
      note: 'Runs the morning shift',
    });
    // The change awaits a decision; the officer who proposed it is told that another officer decides it.
    await expect(panel.getByRole('heading', { name: 'Awaiting a decision' })).toBeVisible();
    await expect(
      panel.getByText(
        'You proposed this change. Another officer decides it, unless you are a Platform Admin.',
      ),
    ).toBeVisible();
    await expect(panel.getByRole('button', { name: PROPOSE })).toHaveCount(0);
    expect(await page.content()).not.toContain(PLANTED);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (D-09-09 (e), AC-STAFFADM-19): a decision that names a bundle, another proposal, or another version; or an approval that does not say the person is signed out.
  test('an officer approves the change awaiting a decision: the change read is named, no bundle is sent, and the role is the new one', async ({
    page,
  }) => {
    const { api, watch } = await open(page, KOFI, {
      permissions: ROLE_OFFICER,
      identities: [working()],
      bundleChanges: [openChange()],
    });
    const panel = authorityPanel(page);
    await expect(panel.getByText('A Platform Admin decides this change.')).toBeVisible();

    await panel.getByRole('button', { name: APPROVE }).click();
    const dialog = page.getByRole('alertdialog', { name: APPROVAL });
    await expect(dialog).toContainText('From Ops Staff to Senior Ops');
    await expect(dialog).toContainText('Role change');
    await expect(dialog).toContainText('Abena Owusu');
    await dialog.getByRole('button', { name: APPROVE }).click();

    await expect(
      page.getByText(
        'Kofi Boateng now has the role Senior Ops and is signed out of every session.',
      ),
    ).toBeVisible();
    const [request] = roleActs(api);
    expect(request?.path).toBe(`/api/v1/staff-identities/${IDS.kofi}/bundle/approve`);
    expect(request?.ifMatch).toBe('"v1"');
    expect(request?.idempotencyKey).toBeUndefined();
    expect(request?.body).toEqual({ bundle_change_id: openChange().id, approved: true });
    // The record and the history are read again: the role is the new one and the change is approved, with its decider.
    await expect(panel.getByText('Senior Ops', { exact: true }).first()).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'Awaiting a decision' })).toHaveCount(0);
    await expect(panel.getByRole('listitem').first()).toContainText('Approved');
    await expect(panel.getByRole('listitem').first()).toContainText('Synthetic Officer');
    expect(await page.content()).not.toContain(PLANTED);
    expect(api.unexpected).toEqual([]);
    expect(watch.problems).toEqual([]);
  });

  // Break caught (D-09-21): a change of one's own role offered, which the server refuses.
  test('no act is offered on the signed-in person’s own account, and one line says why', async ({
    page,
  }) => {
    const { api } = await open(page, OWN, {
      permissions: ROLE_OFFICER,
      identities: [me()],
    });
    const panel = authorityPanel(page);
    await expect(
      panel.getByText('You can’t propose or decide a change to your own role.'),
    ).toBeVisible();
    await expect(panel.getByRole('button')).toHaveCount(0);
    expect(roleActs(api)).toEqual([]);
  });

  // Break caught (the owner's requirement): the warning lifted by a reload that failed, a decision offered on the history the server refused, the note lost, or the decision sent again by itself.
  test('a decision on a change another officer replaced: out of date through a reload that fails, then the new change, named by the next decision', async ({
    page,
  }) => {
    const { api } = await open(page, KOFI, {
      permissions: ROLE_OFFICER,
      identities: [working()],
      bundleChanges: [openChange()],
    });
    const panel = authorityPanel(page);
    await panel.getByRole('button', { name: APPROVE }).click();
    const dialog = page.getByRole('alertdialog', { name: APPROVAL });
    await dialog.getByRole('textbox', { name: /Note/ }).fill('Checked with the hub lead');
    // Another officer refused the change and proposed another meanwhile.
    const [first] = api.world.bundleChanges;
    if (first === undefined) throw new Error('The stand-in has no change');
    Object.assign(first, {
      state: 'REJECTED',
      approved_by: IDS.maker,
      approved_by_name: 'Abena Owusu',
      decided_at: '2026-12-05T09:00:00.000Z',
    });
    const replaced = openChange({
      id: 'e1000000-0000-4000-8000-000000000002',
      proposed_by_name: 'Kwame Mensah',
      proposed_at: '2026-12-05T09:05:00.000Z',
      reason_code: 'ASSIGNMENT_CORRECTION',
      reason_label: 'Assignment correction',
    });
    api.world.bundleChanges.unshift(replaced);
    await dialog.getByRole('button', { name: APPROVE }).click();
    await expect(dialog.getByText(CHANGED)).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    // Out of date: the banner, and no act of the authority or of the standing.
    await expect(page.getByText(CHANGED)).toBeVisible();
    await expect(panel.getByRole('button', { name: APPROVE })).toHaveCount(0);

    // A reload whose history fails lifts nothing.
    api.world.failNextHistory = true;
    const before = historyReads(api).length;
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect.poll(() => historyReads(api).length).toBe(before + 1);
    await expect(panel.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(page.getByText(CHANGED)).toBeVisible();
    await expect(panel.getByRole('button', { name: APPROVE })).toHaveCount(0);

    // The reload that mends: the new change, and the decision offered on it.
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(page.getByText(CHANGED)).toHaveCount(0);
    await expect(panel).toContainText('Kwame Mensah');
    expect(roleActs(api)).toHaveLength(1);

    await panel.getByRole('button', { name: APPROVE }).click();
    const again = page.getByRole('alertdialog', { name: APPROVAL });
    await expect(again).toContainText('Assignment correction');
    await expect(again.getByRole('textbox', { name: /Note/ })).toHaveValue(
      'Checked with the hub lead',
    );
    await again.getByRole('button', { name: APPROVE }).click();
    await expect(page.getByText(/now has the role Senior Ops/)).toBeVisible();
    expect(roleActs(api)[1]?.body).toEqual({
      bundle_change_id: replaced.id,
      approved: true,
      note: 'Checked with the hub lead',
    });
    expect(api.unexpected).toEqual([]);
  });

  // Break caught: a decision offered again on a change another officer already decided.
  test('a change another officer already decided is shown decided after the reload, with no decision offered', async ({
    page,
  }) => {
    const { api } = await open(page, KOFI, {
      permissions: ROLE_OFFICER,
      identities: [working()],
      bundleChanges: [openChange()],
    });
    const panel = authorityPanel(page);
    await panel.getByRole('button', { name: REFUSE }).click();
    const [change] = api.world.bundleChanges;
    if (change === undefined) throw new Error('The stand-in has no change');
    Object.assign(change, {
      state: 'APPROVED',
      approved_by: IDS.maker,
      approved_by_name: 'Abena Owusu',
      decided_at: '2026-12-05T09:00:00.000Z',
    });
    const dialog = page.getByRole('alertdialog', {
      name: 'Refuse the change of role for Kofi Boateng?',
    });
    await dialog.getByRole('button', { name: REFUSE }).click();
    await dialog.getByRole('button', { name: 'Reload the record' }).click();

    await expect(page.getByText(CHANGED)).toHaveCount(0);
    await expect(panel.getByRole('heading', { name: 'Awaiting a decision' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: APPROVE })).toHaveCount(0);
    await expect(panel.getByRole('listitem').first()).toContainText('Approved');
    expect(roleActs(api)).toHaveLength(1);
  });

  // Break caught: the decision's two acts a keyboard cannot reach in order, or a dialog that does not give focus back to the act that opened it.
  test('the acts are reached by Tab in the order of the panel, and the dialog gives focus back to the act that opened it', async ({
    page,
  }) => {
    await open(page, KOFI, {
      permissions: ROLE_OFFICER,
      identities: [working()],
      bundleChanges: [openChange()],
    });
    await expect(authorityPanel(page).getByRole('button', { name: REFUSE })).toBeVisible();

    const names = await reachableNames(page, false);
    expect(names.indexOf(APPROVE)).toBeGreaterThanOrEqual(0);
    expect(names.indexOf(APPROVE)).toBeLessThan(names.indexOf(REFUSE));

    const approve = authorityPanel(page).getByRole('button', { name: APPROVE });
    await approve.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alertdialog', { name: APPROVAL })).toBeVisible();
    expect(await focusPlace(page)).toBe('dialog');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(approve).toBeFocused();
  });
});
