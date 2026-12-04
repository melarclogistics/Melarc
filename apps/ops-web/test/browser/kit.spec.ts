import type { Locator, Page } from '@playwright/test';
import { expect, test } from './support/guarded-test';

import {
  animationsDone,
  settled,
  stepIncludingLinks,
  watchPage,
  wcagViolations,
} from './support/page';
import { onePixelPng } from './support/png';
import { withScrollbars } from './support/scrollbars';
import { expectWholeInTheWindow } from './support/whole';
import { wordsOf } from './support/words';

/**
 * The Melarc component kit in the development-only showcase (`/__showcase/kit/<group>`; redesign step R5; COMPONENT_PATTERNS section 37), in a real browser: the
 * checks that jsdom cannot make. An automated WCAG 2.2 scan of every page in both themes and of the states that open; the sizes, positions and looks that only
 * the stylesheet gives (the rows at 36, 52 and 56px, the panel at 360 to 420px, the code at 26/32, the label column at 110px, the radii); the keyboard and
 * pointer behaviour of each component; and what moves, and that it does not under reduced motion. They do not replace the recorded keyboard-only and
 * screen-reader passes. The same pages built for production under the strict policy are `kit-policy.spec.ts`.
 */
const KIT = '/__showcase/kit';

type Scheme = 'light' | 'dark';

interface OpenOptions {
  readonly scheme?: Scheme;
  readonly reducedMotion?: boolean;
  readonly forcedColors?: boolean;
  readonly width?: number;
  readonly height?: number;
}

async function openKit(page: Page, group: string, options: OpenOptions = {}) {
  const seen = watchPage(page);
  if (options.width !== undefined || options.height !== undefined)
    await page.setViewportSize({ width: options.width ?? 1280, height: options.height ?? 900 });
  if (options.scheme !== undefined) await page.emulateMedia({ colorScheme: options.scheme });
  if (options.reducedMotion === true) await page.emulateMedia({ reducedMotion: 'reduce' });
  if (options.forcedColors === true) await page.emulateMedia({ forcedColors: 'active' });
  await page.goto(`${KIT}/${group}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Kit showcase' })).toBeVisible();
  return seen;
}

/** A specimen of the page by the start of its caption. */
const specimen = (page: Page, caption: string): Locator =>
  page.getByRole('figure', {
    name: new RegExp(`^${caption.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
  });

/** One number of the computed style of an element, in pixels. */
const px = (locator: Locator, property: string): Promise<number> =>
  locator.evaluate(
    (element, name) => parseFloat(getComputedStyle(element).getPropertyValue(name)),
    property,
  );

/** The box of an element, which a test cannot do without. */
async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (found === null) throw new Error('The element has no box on the page.');
  return found;
}

/**
 * Waits until nothing in the element is moving. A dialog zooms in for 200ms, and a box measured on the way is a few hundredths of a pixel smaller than the one it ends as (a button of 56px read 55.85 on the
 * runner), and boxes measured one after another on the way are not on one line (the place of a photo read 2.13px off its buttons). What never ends (a spinner) is not waited for.
 */
async function atRest(locator: Locator): Promise<void> {
  await locator.evaluate((element) =>
    Promise.allSettled(
      element
        .getAnimations({ subtree: true })
        .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime ?? 0))
        .map((animation) => animation.finished),
    ),
  );
}

/** The colour a design token resolves to in this page, as the browser writes it. */
function resolvedColour(
  page: Page,
  token: string,
  property: 'color' | 'backgroundColor',
): Promise<string> {
  return page.evaluate(
    ([name, wanted]) => {
      const probe = document.createElement('span');
      probe.style.color = `var(${name})`;
      probe.style.backgroundColor = `var(${name})`;
      document.body.append(probe);
      const colour = getComputedStyle(probe)[wanted === 'color' ? 'color' : 'backgroundColor'];
      probe.remove();
      return colour;
    },
    [token, property] as const,
  );
}

/** Whether keyboard focus is inside an element that matches the selector. */
const focusIn = (page: Page, selector: string): Promise<boolean> =>
  page.evaluate((within) => document.activeElement?.closest(within) != null, selector);

/** How far the document is wider than the window; zero or less means no sideways scrolling. */
const overflow = (page: Page): Promise<number> =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

/** The shadow a design token resolves to in this page, as the browser writes it. */
function resolvedShadow(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement('span');
    probe.style.boxShadow = `var(${name})`;
    document.body.append(probe);
    const shadow = getComputedStyle(probe).boxShadow;
    probe.remove();
    return shadow;
  }, token);
}

/** The computed colour of an element: its text (`color`) or its fill (`backgroundColor`). */
const colourOf = (locator: Locator, property: 'color' | 'backgroundColor'): Promise<string> =>
  locator.evaluate((element, name) => getComputedStyle(element)[name], property);

const GROUPS = [
  'header',
  'data',
  'panels',
  'menus',
  'forms',
  'lists',
  'badges',
  'states',
  'overlays',
  'photos',
  'example-queue',
  'example-record',
  'example-form',
  'example-builder',
  'example-count',
] as const;

test.describe('the kit pages: WCAG 2.2 in both themes', () => {
  // Break caught: a component whose colours, sizes, names or roles fail a rule that contrast figures and jsdom cannot see, in either theme: a scan on a page whose
  // theme was never applied, which is why the page's own ground is compared.
  for (const scheme of ['light', 'dark'] as const) {
    for (const group of GROUPS) {
      test(`the ${group} page has no violation in the ${scheme} theme`, async ({ page }) => {
        const seen = await openKit(page, group, { scheme });
        const ground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        expect(ground).toBe(await resolvedColour(page, '--color-surface-page', 'backgroundColor'));

        expect(await wcagViolations(page)).toEqual([]);
        expect(seen.problems).toEqual([]);
      });
    }
  }

  // Break caught: the theme forced by the attribute a person's choice writes (step R4) differing from the one the system sets.
  test('follows the root data-theme before the system, and has no violation either way', async ({
    page,
  }) => {
    await openKit(page, 'data', { scheme: 'light' });
    const light = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);

    await page.getByRole('button', { name: 'Dark', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe(
      light,
    );
    expect(await wcagViolations(page)).toEqual([]);
  });
});

test.describe('the states that open something: WCAG 2.2 in both themes', () => {
  // Break caught: an overlay, a panel or a bar that fails a rule only while it is showing (the surface of a popover, the ring on a close button, the colours of
  // a bar over the rows), in either theme, which a scan of the page with everything closed never sees.
  for (const scheme of ['light', 'dark'] as const) {
    test(`has no violation with the filter popover open, in the ${scheme} theme`, async ({
      page,
    }) => {
      await openKit(page, 'header', { scheme });
      await specimen(page, 'Three filters, with Clear all')
        .getByRole('button', { name: 'Filter', exact: true })
        .click();
      await expect(page.getByRole('dialog', { name: 'Filter' })).toBeVisible();

      expect(await wcagViolations(page)).toEqual([]);
    });

    // Break caught: the docked panel's surface, its close button or its heading failing a rule only while it is open beside the list (found with the others of this
    // block: the dialog role without a modal, the shadow over the list).
    test(`has no violation with the side panel open beside the list, in the ${scheme} theme`, async ({
      page,
    }) => {
      await openKit(page, 'panels', { scheme, width: 1440 });
      await specimen(page, 'Beside a list of sample requests')
        .getByRole('button', { name: 'Open ACC-PR-7KQ2MZ' })
        .click();
      await expect(page.getByRole('dialog', { name: 'ACC-PR-7KQ2MZ' })).toBeVisible();

      expect(await wcagViolations(page)).toEqual([]);
    });

    // Break caught: the sheet (a modal dialog on the sheet primitive, with the page behind it hidden from assistive technology) failing a rule at the width of a phone.
    test(`has no violation with the side panel open as a full-screen sheet at 390px, in the ${scheme} theme`, async ({
      page,
    }) => {
      await openKit(page, 'panels', { scheme, width: 390 });
      const row = specimen(page, 'Beside a list of sample requests').getByRole('button', {
        name: 'Open ACC-PR-7KQ2MZ',
      });
      await row.scrollIntoViewIfNeeded();
      await row.click();
      await expect(page.getByRole('dialog', { name: 'ACC-PR-7KQ2MZ' })).toBeVisible();

      expect(await wcagViolations(page)).toEqual([]);
    });

    // Break caught: text on the tint of a chosen row below 4.5 to 1 (the muted name under a code was 4.2 to 1 on it in the light theme: this scan found it), or the bar of
    // acts over the rows failing a rule.
    test(`has no violation with rows chosen and the bar of acts showing, in the ${scheme} theme`, async ({
      page,
    }) => {
      await openKit(page, 'data', { scheme });
      const two = specimen(page, 'Two lines (a code over a name)');
      await two.getByRole('checkbox', { name: 'Select ACC-PR-4HT9WD' }).check();
      await two.getByRole('checkbox', { name: 'Select ACC-PR-3NP6VB' }).check();
      await expect(two.getByRole('group', { name: 'Actions for the chosen rows' })).toBeVisible();

      expect(await wcagViolations(page)).toEqual([]);
    });
  }
});

test.describe('PageHeader, ViewTabs and FilterBar in a browser', () => {
  // Break caught: a title that is not the size, weight and tightness of the redesign, or a count that reads as part of it.
  test('draws the title at 24/30 in weight 700 and the count apart from it', async ({ page }) => {
    await openKit(page, 'header');
    const header = specimen(page, 'With a description, a count and an action');
    const title = header.getByRole('heading', { level: 1, name: 'Pickup requests' });

    expect(await px(title, 'font-size')).toBe(24);
    expect(await px(title, 'line-height')).toBe(30);
    expect(await title.evaluate((element) => getComputedStyle(element).fontWeight)).toBe('700');
    expect(await px(title, 'letter-spacing')).toBeCloseTo(-0.48, 1);
    expect(await header.locator('.ui-page-head__count').textContent()).toContain('128');
  });

  // Break caught: the freshness line that lies: not busy while a read is under way, or failing to tell of a failure and to offer the retry.
  test('tells the freshness: updated, checking, failed and updated again, with Refresh in each', async ({
    page,
  }) => {
    await openKit(page, 'header');
    const line = specimen(page, 'Freshness: updated (press Refresh');

    await expect(line.getByRole('status')).toHaveText('Updated 09:42');
    await line.getByRole('button', { name: 'Refresh' }).click();
    await expect(line.getByRole('status')).toHaveText('Checking…');
    await expect(line.getByRole('button', { name: 'Refresh' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    await expect(line.getByRole('status')).toContainText(
      'Refresh failed. Last successful check: 09:42',
    );
    await expect(line.getByRole('status')).toHaveText('Updated 09:42');
  });

  // Break caught: actions that are cut off or push the page sideways on a phone.
  test('wraps its actions under the title and pushes the page nowhere at 390px', async ({
    page,
  }) => {
    await openKit(page, 'header', { width: 390 });

    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const narrow = specimen(page, 'In a narrow room: the actions wrap');
    const button = narrow.getByRole('button', { name: 'Book a pickup' });
    const right = (await box(button)).x + (await box(button)).width;
    expect(right).toBeLessThanOrEqual(390);
  });

  // Break caught: an underline that appears at once, one that takes another time than the token's, or one that moves under reduced motion.
  for (const reduced of [false, true]) {
    test(`grows the underline of the current view over the motion token's time${reduced ? ' (none under reduced motion)' : ''}`, async ({
      page,
    }) => {
      await openKit(page, 'header', { reducedMotion: reduced });
      const tab = specimen(page, 'Four views with counts').getByRole('tab', {
        name: /^Needs decision/,
      });

      const underline = await tab.evaluate((element) => {
        const style = getComputedStyle(element, '::after');
        return { duration: style.transitionDuration, height: style.height, scale: style.transform };
      });

      expect(underline.height).toBe('2px');
      expect(underline.scale).toBe('matrix(1, 0, 0, 1, 0, 0)');
      expect(underline.duration).toBe(reduced ? '0s' : '0.2s');
    });
  }

  // Break caught: the Ink pill on the wrong tab, or the keys of a tab list not working in a real browser.
  test('fills the count of the current view in Ink, and the arrows, Home and End move and choose', async ({
    page,
  }) => {
    await openKit(page, 'header');
    const views = specimen(page, 'Four views with counts');
    const pill = (name: RegExp) => views.getByRole('tab', { name }).locator('.ui-view-tabs__count');
    const ink = await resolvedColour(page, '--color-action-primary', 'backgroundColor');

    expect(
      await pill(/^Needs decision/).evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      ),
    ).toBe(ink);
    expect(
      await pill(/^Confirmed/).evaluate((element) => getComputedStyle(element).backgroundColor),
    ).not.toBe(ink);
    await views.getByRole('tab', { name: /^Needs decision/ }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(views.getByRole('tab', { name: /^Confirmed/ })).toBeFocused();
    // The arrows only move (task R5.2, M12: manual activation): the view changes, and the page reads the server, on Enter or Space.
    await expect(views.getByRole('tab', { name: /^Confirmed/ })).toHaveAttribute(
      'aria-selected',
      'false',
    );
    await page.keyboard.press('Enter');
    await expect(views.getByRole('tab', { name: /^Confirmed/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(
      await pill(/^Confirmed/).evaluate((element) => getComputedStyle(element).backgroundColor),
    ).toBe(ink);
    await page.keyboard.press('End');
    await expect(views.getByRole('tab', { name: /^All/ })).toBeFocused();
    await page.keyboard.press('Home');
    await expect(views.getByRole('tab', { name: /^Needs decision/ })).toBeFocused();
  });

  // Break caught (the Product Owner, 9 November 2026): views that run off a narrow screen with nothing to say so, so that the last one looks like the last, or the current view left
  // behind the edge. The end that is cut off fades, the current view is brought into view, and the keys move focus as they did.
  for (const width of [320, 390]) {
    test(`fades the cut-off end of the views, and brings the current view into view, at ${String(width)} px`, async ({
      page,
    }) => {
      await openKit(page, 'header', { width, height: 900 });
      const maskOf = (row: Locator): Promise<string> =>
        row.evaluate((element) => getComputedStyle(element).maskImage);

      // The first view current: its end is cut off and fades, its start is not.
      const first = specimen(page, 'In a narrow room: the list scrolls inside its own box');
      const row = first.locator('.ui-view-tabs__scroll');
      expect(
        await row.evaluate((element) => element.scrollWidth - element.clientWidth),
      ).toBeGreaterThan(0);
      await expect(row).toHaveAttribute('data-fade', 'end');
      expect(await maskOf(row)).toContain('linear-gradient');

      // The keys are the same: End moves focus to the last view and the row follows it, so that the start is cut off now and the end is not.
      await first.getByRole('tab', { name: /^Needs decision/ }).focus();
      await page.keyboard.press('End');
      await expect(first.getByRole('tab', { name: /^All/ })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(first.getByRole('tab', { name: /^All/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(row).toHaveAttribute('data-fade', 'start');

      // The last view current when the list is drawn (an address names it): it is whole inside the row, and the start fades.
      const last = specimen(
        page,
        'In a narrow room, the last view current: it is brought into view and the start fades',
      );
      await last.scrollIntoViewIfNeeded();
      const lastRow = last.locator('.ui-view-tabs__scroll');
      const room = await box(lastRow);
      const current = await box(last.getByRole('tab', { name: /^All/ }));
      expect(current.x).toBeGreaterThanOrEqual(room.x - 0.5);
      expect(current.x + current.width).toBeLessThanOrEqual(room.x + room.width + 0.5);
      await expect(lastRow).toHaveAttribute('data-fade', 'start');
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    });
  }

  // Break caught (the Product Owner, 10 November 2026): a view reached by an arrow key that the browser leaves half in view (Chromium scrolls a focused tab only when none of it is in view) or scrolls
  // just into the list, so that its words lie under the fade at the edge, half erased, until the person scrolls. The row keeps the view clear of each end that fades by the width of the fade.
  for (const width of [320, 390]) {
    test(`keeps a view reached by the arrow keys out of the fade at the edge of the list, at ${String(width)} px`, async ({
      page,
    }) => {
      await openKit(page, 'header', { width, height: 900 });
      const views = specimen(page, 'In a narrow room: the list scrolls inside its own box');
      const row = views.locator('.ui-view-tabs__scroll');
      const count = await views.getByRole('tab').count();
      expect(count).toBeGreaterThan(2);
      const clearOfTheFade = () =>
        row.evaluate((element) => {
          const room = element.getBoundingClientRect();
          const reached = document.activeElement?.getBoundingClientRect();
          if (reached === undefined) return 'nothing has focus';
          const fade = parseFloat(getComputedStyle(document.documentElement).fontSize) * 1.5;
          const startFades = element.scrollLeft > 1;
          const endFades = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
          const where = `the view is at ${String(Math.round(reached.left - room.left))} to ${String(Math.round(reached.right - room.left))} of a list ${String(Math.round(room.width))} wide, scrolled ${String(Math.round(element.scrollLeft))} of ${String(Math.round(element.scrollWidth - element.clientWidth))}, the fade ${String(fade)}`;
          if (startFades && reached.left < room.left + fade - 1)
            return `under the fade at the start: ${where}`;
          if (endFades && reached.right > room.right - fade + 1)
            return `under the fade at the end: ${where}`;
          return 'clear';
        });

      await views.getByRole('tab').first().focus();
      // Forward to the last view, then back to the first: each one reached lies clear of the end that fades.
      const keys = [
        ...Array.from({ length: count - 1 }, () => 'ArrowRight'),
        ...Array.from({ length: count - 1 }, () => 'ArrowLeft'),
      ];
      for (const key of keys) {
        await page.keyboard.press(key);
        await expect.poll(clearOfTheFade).toBe('clear');
      }
    });
  }

  // Break caught (the Product Owner, 10 November 2026): a search that is only behind the Filter button, so that a person has to open something to find a name; or a field that is cut off, or
  // makes the page scroll sideways, on a phone.
  for (const width of [1280, 390, 320]) {
    test(`draws the search field in the bar, in view with nothing opened, at ${String(width)} px`, async ({
      page,
    }) => {
      await openKit(page, 'header', { width, height: 900 });
      const bar = specimen(page, 'A search field, always in the bar');
      const field = bar.getByRole('searchbox', { name: 'Search by name or email' });
      await field.scrollIntoViewIfNeeded();
      await expect(field).toBeVisible();
      await expect(bar.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);

      const barBox = await box(bar.getByRole('group', { name: 'Filters' }));
      const fieldBox = await box(field);
      expect(fieldBox.x).toBeGreaterThanOrEqual(barBox.x - 0.5);
      expect(fieldBox.x + fieldBox.width).toBeLessThanOrEqual(barBox.x + barBox.width + 0.5);
      // The field has room to be typed in (a phone's row of its own is the whole bar's width less the button).
      expect(fieldBox.width).toBeGreaterThanOrEqual(width <= 390 ? 150 : 250);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    });
  }

  // Break caught: a chip that cannot be removed with the keyboard, or one that loses the person's place.
  test('removes a chip from the keyboard and focus stays in the bar; the popover opens, takes focus and gives it back', async ({
    page,
  }) => {
    await openKit(page, 'header');
    const bar = specimen(page, 'Three filters, with Clear all').getByRole('group', {
      name: 'Filters',
    });

    await bar.getByRole('button', { name: 'Remove filter: Service date: this week' }).focus();
    await page.keyboard.press('Enter');
    await expect(
      bar.getByRole('button', { name: 'Remove filter: State: Confirmed' }),
    ).toBeFocused();
    await expect(bar.getByText('Service date: this week')).toHaveCount(0);

    const add = bar.getByRole('button', { name: 'Filter', exact: true });
    await add.focus();
    await page.keyboard.press('Enter');
    const popover = page.getByRole('dialog', { name: 'Filter' });
    await expect(popover).toBeVisible();
    expect(await focusIn(page, '[data-slot="popover-content"]')).toBe(true);
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(add).toBeFocused();
  });

  // Break caught: the bar's dashed button drawn as an ordinary one, the chips and the button not sharing a line, or the bar wider than a phone.
  test('draws the Filter button dashed, on the line of the chips, and wraps without sideways scrolling at 390px', async ({
    page,
  }) => {
    await openKit(page, 'header', { width: 390 });
    const bar = specimen(page, 'Three filters, with Clear all').getByRole('group', {
      name: 'Filters',
    });
    const add = bar.getByRole('button', { name: 'Filter', exact: true });

    expect(await add.evaluate((element) => getComputedStyle(element).borderTopStyle)).toBe(
      'dashed',
    );
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect((await box(add)).height).toBeGreaterThanOrEqual(32);
  });
});

test.describe('DataTable in a browser', () => {
  // Break caught: a row taller or shorter than the density says: 36px for a line, 52px for a code over a name, 56px for a tablet.
  for (const [caption, label, height] of [
    ['Single line, 36px rows', 'Pickup requests, single line', 36],
    ['Two lines (a code over a name)', 'Pickup requests, two lines', 52],
    ['Touch rows, 56px', 'Pickup requests, touch rows', 56],
  ] as const) {
    test(`draws its rows ${String(height)}px tall`, async ({ page }) => {
      await openKit(page, 'data');
      const rows = specimen(page, caption).getByRole('table', { name: label }).locator('tbody tr');

      expect((await box(rows.first())).height).toBeCloseTo(height, 0);
      expect((await box(rows.nth(1))).height).toBeCloseTo(height, 0);
    });
  }

  // Break caught (the older Table's browser test, held here since run 5 Stage 4 retired it): an order that is asked for with the mouse and not with the keyboard, or shown by an arrow alone.
  // `aria-sort` is what assistive technology reads, and focus must stay on the control that was used, which the page's new order must not replace.
  test('asks for an order from the keyboard, says it with aria-sort, and keeps focus on the control', async ({
    page,
  }) => {
    await openKit(page, 'data');
    const ordered = specimen(page, 'Ordered by a column');
    const heading = ordered.getByRole('columnheader', { name: 'Service date' });
    const button = heading.getByRole('button', { name: 'Service date' });
    const firstDate = () => ordered.locator('tbody tr').first().locator('td').nth(1).textContent();
    await expect(heading).toHaveAttribute('aria-sort', 'ascending');
    const ascending = await firstDate();

    await button.focus();
    await page.keyboard.press('Enter');

    await expect(heading).toHaveAttribute('aria-sort', 'descending');
    await expect(button).toBeFocused();
    expect(await firstDate()).not.toBe(ascending);
    await page.keyboard.press('Space');
    await expect(heading).toHaveAttribute('aria-sort', 'ascending');
    await expect(button).toBeFocused();
    expect(await firstDate()).toBe(ascending);
  });

  // Break caught: the code in the body face, or too light.
  test('sets the codes in the monospaced face at weight 600', async ({ page }) => {
    await openKit(page, 'data');
    const code = specimen(page, 'Single line, 36px rows').locator('tbody .ui-code').first();

    const look = await code.evaluate((element) => {
      const style = getComputedStyle(element);
      return { family: style.fontFamily, weight: style.fontWeight };
    });
    expect(look.family).toContain('JetBrains Mono');
    expect(look.weight).toBe('600');
  });

  // Break caught: the open act as a handler on a smaller target: a click anywhere on the row, on a cell that holds no control, must open the record.
  test('opens the record on a press anywhere on the row, through the one button in the code cell', async ({
    page,
  }) => {
    await openKit(page, 'data');
    const specimenBox = specimen(page, 'Single line, 36px rows');
    const row = specimenBox.getByRole('table').locator('tbody tr').nth(2);
    // The last cell that is drawn: the packages column goes first when the table's box is narrow (task R5.2, M12: priority 3), so it is not always there.
    const target = await box(row.locator('td:visible').last());
    const button = row.getByRole('button', { name: /^Open ACC-PR-2MX8RC/ });

    // The button is stretched: its pseudo-element covers the row, so a press at the far end of the row is a press on it.
    expect((await box(button)).width).toBeLessThan(target.x);
    await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);

    await expect(specimenBox.getByText('Opened ACC-PR-2MX8RC.')).toBeVisible();
  });

  // Break caught: Space opening the record, Enter doing nothing, or the arrows leaving the row they are on.
  test('moves between rows with the arrows, opens with Enter and chooses with Space', async ({
    page,
  }) => {
    await openKit(page, 'data');
    const two = specimen(page, 'Two lines (a code over a name)');
    const open = (code: string) => two.getByRole('button', { name: new RegExp(`^Open ${code}`) });

    await open('ACC-PR-7KQ2MZ').focus();
    await page.keyboard.press('ArrowDown');
    await expect(open('ACC-PR-4HT9WD')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');
    await expect(open('ACC-PR-7KQ2MZ')).toBeFocused();
    await page.keyboard.press('End');
    // The last of the eight sample rows.
    await expect(open('ACC-PR-5RB7ZK')).toBeFocused();
    await page.keyboard.press('Home');

    await page.keyboard.press('Space');
    await expect(two.getByRole('checkbox', { name: 'Select ACC-PR-7KQ2MZ' })).toBeChecked();
    await expect(two.locator('.showcase-kit-opened')).toHaveText('No record is open.');
    await page.keyboard.press('Enter');
    await expect(
      two.getByText('Opened ACC-PR-7KQ2MZ. The page decides what that shows.'),
    ).toBeVisible();
  });

  // Break caught: a bar that is not announced, whose act does not reach the rows it can act on, that counts a row it cannot act on, or that moves the rows more than once. The
  // bar is above the rows and sticks (task R5.2, M12: it used to float over the last rows and push none), so the rows move down by its height once, when it comes.
  test('brings the bar of acts in above the rows, counts the rows it can act on, and confirms them', async ({
    page,
  }) => {
    await openKit(page, 'data');
    const two = specimen(page, 'Two lines (a code over a name)');
    const first = two.getByRole('table').locator('tbody tr').first();
    // Where the first row is in the document: the page scrolls to the boxes that are checked, so a position in the window would change.
    const fromTop = async (): Promise<number> =>
      (await box(first)).y + (await page.evaluate(() => window.scrollY));
    const before = await fromTop();

    // Two that are waiting, and one that is confirmed already: the bar counts three chosen, and the act is for the two it can be taken on.
    await two.getByRole('checkbox', { name: 'Select ACC-PR-7KQ2MZ' }).check();
    await two.getByRole('checkbox', { name: 'Select ACC-PR-9WXH4T' }).check();
    await two.getByRole('checkbox', { name: 'Select ACC-PR-4HT9WD' }).check();
    const bar = two.getByRole('group', { name: 'Actions for the chosen rows' });
    await expect(bar).toBeVisible();
    await expect(bar.getByText('3 selected')).toBeVisible();
    await expect(bar.getByText('1 is already confirmed or cancelled')).toBeVisible();
    await expect(two.getByRole('status').filter({ hasText: '3 selected' })).toHaveCount(1);
    const height = (await box(bar)).height;
    await expect
      .poll(async () => Math.round((await fromTop()) - before))
      .toBeGreaterThanOrEqual(Math.round(height) - 1);
    expect((await fromTop()) - before).toBeLessThanOrEqual(height + 24);

    await bar.getByRole('button', { name: 'Confirm 2' }).click();
    await expect(bar).toBeHidden();
    await expect(first.locator('xpath=..').locator('tr[data-changed="true"]')).toHaveCount(2);
  });

  // Break caught: a bar that appears with no slide and no fade, or that slides for a person who asked the system for less motion. The bar is read the moment
  // it is drawn (before any frame has moved it), so the check does not depend on how fast the machine is.
  for (const reduced of [false, true]) {
    test(`brings the bar of acts in 12px high and faded${reduced ? ' (it does not under reduced motion)' : ''}`, async ({
      page,
    }) => {
      await openKit(page, 'data', { reducedMotion: reduced });

      // React draws the bar in a microtask after the press (a script's click has not returned yet): the page waits for microtasks only, never for a frame, so that
      // the bar is read as it is drawn, before anything has moved it.
      const first = await page.evaluate(async () => {
        const box = document.querySelector<HTMLElement>('[aria-label="Select ACC-PR-4HT9WD"]');
        box?.click();
        for (let turn = 0; turn < 8; turn += 1) {
          if (document.querySelector('.ui-data-table__bulk') !== null) break;
          await Promise.resolve();
        }
        const bar = document.querySelector('.ui-data-table__bulk');
        if (bar === null) return null;
        const style = getComputedStyle(bar);
        return { opacity: Number(style.opacity), y: new DOMMatrix(style.transform).m42 };
      });

      expect(first).not.toBeNull();
      if (reduced) {
        expect(first?.opacity).toBe(1);
        expect(first?.y).toBe(0);
      } else {
        // Not yet at its place: the 12px it comes in from (above, since the bar is above the rows), less what the first moment of the move has covered.
        expect(first?.opacity).toBeLessThan(1);
        expect(first?.y).toBeLessThan(-6);
        expect(first?.y).toBeGreaterThanOrEqual(-12);
      }
    });
  }

  // Break caught: a highlight that never plays, one that plays under reduced motion, or one of another time than the token's 900ms.
  for (const reduced of [false, true]) {
    test(`highlights a changed row over the 900ms token${reduced ? ' (not under reduced motion)' : ''}`, async ({
      page,
    }) => {
      await openKit(page, 'data', { reducedMotion: reduced });
      const two = specimen(page, 'Two lines (a code over a name)');
      await two.getByRole('checkbox', { name: 'Select ACC-PR-7KQ2MZ' }).check();
      await two.getByRole('button', { name: 'Confirm 1' }).click();

      const changed = two.locator('tr[data-changed="true"]').first();
      await expect(changed).toBeVisible();
      const animation = await changed.evaluate((element) => {
        const style = getComputedStyle(element);
        return { name: style.animationName, duration: style.animationDuration };
      });
      expect(animation.name).toBe('ui-data-table-changed');
      expect(animation.duration).toBe(reduced ? '0s' : '0.9s');
    });
  }

  // Break caught (the Product Owner, 10 November 2026): a row act that waits for the pointer (invisible until the row is hovered or has focus), so that a person on a keyboard, on a screen
  // with no hover or whose pointer has not reached the row does not see that the row has one. It is drawn at rest, at the desk's width, on every row that has one.
  test('draws the inline act at rest on every row that has one, with no pointer over the table', async ({
    page,
  }) => {
    await openKit(page, 'data', { width: 1280, height: 900 });
    const two = specimen(page, 'Two lines (a code over a name)');
    const rows = two.getByRole('table').locator('tbody tr');
    const acts = two.getByRole('button', { name: /^Confirm ACC-PR/ });

    // The first row is waiting for confirmation; the second is confirmed already, so it has no act.
    await expect(acts.first()).toBeVisible();
    await expect(rows.nth(1).getByRole('button', { name: /^Confirm ACC-PR/ })).toHaveCount(0);
    await page.mouse.move(0, 0);
    const drawn = await acts.evaluateAll((buttons) =>
      buttons.map((button) => {
        const style = getComputedStyle(button);
        const reach = button.getBoundingClientRect();
        return {
          opacity: style.opacity,
          visibility: style.visibility,
          hasBox: reach.width > 0 && reach.height > 0,
        };
      }),
    );
    expect(drawn.length).toBeGreaterThan(0);
    for (const one of drawn)
      expect(one).toEqual({ opacity: '1', visibility: 'visible', hasBox: true });
  });

  // Break caught: a header that scrolls away with the rows, or one that sticks to the page and not to its own box.
  test('keeps the header at the top of its own box while the rows scroll, and scrolls sideways inside it', async ({
    page,
  }) => {
    await openKit(page, 'data', { width: 560 });
    const box20 = specimen(page, 'A box of its own');
    const region = box20.getByRole('region', { name: 'Pickup requests, in a box' });

    await region.evaluate((element) => {
      element.scrollTop = 120;
    });
    const head = region.locator('thead th').first();
    expect(Math.abs((await box(head)).y - (await box(region)).y)).toBeLessThanOrEqual(1);
    expect(await region.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
      true,
    );
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  // Break caught: a table that makes a phone's page scroll sideways.
  test('scrolls inside its box and not the page at 390px', async ({ page }) => {
    await openKit(page, 'data', { width: 390 });

    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const region = specimen(page, 'Single line, 36px rows').getByRole('region', {
      name: 'Pickup requests, single line',
    });
    expect(await region.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
      true,
    );
  });

  // Break caught: the failure, the empty and the loading shapes missing in a real page, or a loading table that shows rows.
  test('draws loading, empty, filtered, failed and stale states', async ({ page }) => {
    await openKit(page, 'data');

    const loading = specimen(page, 'Loading: rows of its own shape');
    await expect(loading.getByRole('table')).toHaveAttribute('aria-busy', 'true');
    await expect(loading.getByText('ACC-PR-')).toHaveCount(0);
    await expect(loading.getByRole('status')).toHaveText('Loading pickup requests');
    await expect(specimen(page, 'Nothing there').getByText('Nothing is waiting')).toBeVisible();
    await expect(
      specimen(page, 'Nothing fits the filters').getByRole('button', { name: 'Clear the filters' }),
    ).toBeVisible();
    const failed = specimen(page, 'A failure');
    await failed.getByRole('button', { name: 'Retry' }).click();
    await expect(failed.getByRole('alert')).toContainText('Still no answer after 1 try');
    await expect(specimen(page, 'Stale').getByText(/The list may be out of date/)).toBeVisible();
    await expect(specimen(page, 'Stale').getByRole('rowheader')).toHaveCount(6);
  });

  // Break caught: a total the table was not given.
  test('draws no count of its own anywhere on the page', async ({ page }) => {
    await openKit(page, 'data');

    for (const table of await page.getByRole('table').all()) {
      const text = (await table.textContent()) ?? '';
      expect(text).not.toMatch(/\bof \d+\b|\btotal\b|\bshowing\b/i);
    }
  });
});

test.describe('SidePanel, RecordHeader, DescriptionList, Panel and StatTile in a browser', () => {
  const sample = (page: Page) => specimen(page, 'Beside a list of sample requests');

  // Break caught: a panel narrower or wider than the 360 to 420px of the spec, without the 12px corners and the floating shadow.
  test('is 360 to 420px wide, with 12px corners and the one floating shadow, beside the list', async ({
    page,
  }) => {
    await openKit(page, 'panels', { width: 1440 });
    await sample(page).getByRole('button', { name: 'Open ACC-PR-7KQ2MZ' }).click();
    const panel = page.getByRole('dialog', { name: 'ACC-PR-7KQ2MZ' });
    await expect(panel).toBeVisible();

    const width = (await box(panel)).width;
    expect(width).toBeGreaterThanOrEqual(360);
    expect(width).toBeLessThanOrEqual(420);
    expect(await px(panel, 'border-top-left-radius')).toBe(12);
    expect(await panel.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe('none');
  });

  // Break caught: focus left behind the panel when it opens, or lost to the page when it closes: it goes in, and back to the row.
  test('moves focus in when it opens and back to the row when it closes, and Escape closes it', async ({
    page,
  }) => {
    await openKit(page, 'panels', { width: 1440 });
    const row = sample(page).getByRole('button', { name: 'Open ACC-PR-7KQ2MZ' });

    await row.focus();
    await page.keyboard.press('Enter');
    // The panel's own heading: the record headers of the page below carry the same code.
    await expect(
      page.getByRole('dialog', { name: 'ACC-PR-7KQ2MZ' }).getByRole('heading', { level: 2 }),
    ).toBeFocused();
    // The next stop after the heading is the link. Safari's Tab leaves links out of the order and Option+Tab reaches them, so the step is the one a person who reaches
    // links makes in the engine (`stepIncludingLinks`): Tab where Tab does it, and what Option+Tab does where no key can be pressed to.
    await stepIncludingLinks(page);
    await expect(page.getByRole('link', { name: 'Open full page' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'ACC-PR-7KQ2MZ' })).toBeHidden();
    await expect(row).toBeFocused();
  });

  // Break caught: a panel that appears without the 18px slide and the fade, or that moves under reduced motion.
  for (const reduced of [false, true]) {
    test(`comes in 18px and faded${reduced ? ' (it does not under reduced motion)' : ''}`, async ({
      page,
    }) => {
      await openKit(page, 'panels', { width: 1440, reducedMotion: reduced });

      // The panel is read the moment it is drawn: React draws it in a microtask after the press (a script's click has not returned yet), so the page waits for
      // microtasks only and never for a frame, and the check does not depend on how fast the machine is.
      const first = await page.evaluate(async () => {
        const button = [...document.querySelectorAll('button')].find(
          (candidate) => candidate.textContent === 'Open ACC-PR-7KQ2MZ',
        );
        button?.click();
        for (let turn = 0; turn < 8; turn += 1) {
          if (document.querySelector('aside.ui-side-panel') !== null) break;
          await Promise.resolve();
        }
        const aside = document.querySelector('aside.ui-side-panel');
        if (aside === null) return null;
        const style = getComputedStyle(aside);
        return { opacity: Number(style.opacity), x: new DOMMatrix(style.transform).m41 };
      });

      expect(first).not.toBeNull();
      if (reduced) {
        expect(first?.opacity).toBe(1);
        expect(first?.x).toBe(0);
      } else {
        // Not yet at its place: the 18px it comes in from, less what the first moment of the move has covered.
        expect(first?.opacity).toBeLessThan(1);
        expect(first?.x).toBeGreaterThan(9);
        expect(first?.x).toBeLessThanOrEqual(18);
      }
    });
  }

  // Break caught: a sheet that is not the whole screen at 768px and below, or that lets the page behind it be reached; focus not going back to the row.
  for (const width of [768, 390]) {
    test(`is a full-screen sheet at ${String(width)}px that keeps the page out of reach and gives focus back to the row`, async ({
      page,
    }) => {
      await openKit(page, 'panels', { width });
      const row = sample(page).getByRole('button', { name: 'Open ACC-PR-7KQ2MZ' });

      await row.scrollIntoViewIfNeeded();
      await row.click();
      const sheet = page.getByRole('dialog', { name: 'ACC-PR-7KQ2MZ' });
      await expect(sheet).toBeVisible();
      // The sheet slides in: its heading is read where it stands when it has arrived, and not where it was a few frames before (the Product Owner's review of ba9a18c, item 6).
      await animationsDone(sheet);
      expect(Math.round((await box(sheet)).width)).toBe(width);
      // The header is a row with the code at its start, as the docked panel's is, and not a centred column (the primitive's header is a column).
      expect((await box(sheet.getByRole('heading', { level: 2 }))).x).toBeLessThan(width / 4);
      await expect(page.getByRole('heading', { level: 2, name: 'ACC-PR-7KQ2MZ' })).toBeFocused();
      await expect(page.getByRole('button', { name: 'Open ACC-PR-4HT9WD' })).toHaveCount(0);

      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(row).toBeFocused();
    });
  }

  // Break caught: the code of a record not 26/32 in the monospaced face, or a tracker drawn in colours that are not the tokens' for done, current and not reached.
  test('draws the code at 26/32 in the monospaced face, and the stages in the colours of the tokens', async ({
    page,
  }) => {
    await openKit(page, 'panels');
    const header = specimen(page, 'At the second stage');
    const code = header.getByRole('heading', { level: 2, name: 'ACC-PR-7KQ2MZ' });

    expect(await px(code, 'font-size')).toBe(26);
    expect(await px(code, 'line-height')).toBe(32);
    expect(
      await code.locator('.ui-code').evaluate((element) => getComputedStyle(element).fontFamily),
    ).toContain('JetBrains Mono');
    const bars = header.locator('.ui-stage-tracker__bar');
    const colourOf = (index: number) =>
      bars.nth(index).evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(await colourOf(0)).toBe(
      await resolvedColour(page, '--color-text-secondary', 'backgroundColor'),
    );
    // The current bar is Ink, the primary action's colour; crimson is only the small square beside the current label (the brand rule).
    expect(await colourOf(1)).toBe(
      await resolvedColour(page, '--color-action-primary', 'backgroundColor'),
    );
    expect(await colourOf(2)).toBe(
      await resolvedColour(page, '--color-border-default', 'backgroundColor'),
    );
    const square = header
      .locator('.ui-stage-tracker__stage[data-state="current"] .ui-stage-tracker__label')
      .evaluate((element) => getComputedStyle(element, '::before').backgroundColor);
    expect(await square).toBe(
      await resolvedColour(page, '--color-brand-default', 'backgroundColor'),
    );
  });

  // Break caught: a tracker that stacks by the width of the window and not of the room it is in, so that it is squeezed in a narrow column of a wide screen (a
  // panel beside a list): the stages of the narrow specimen are one above the other on a window of 1440px, and those of the wide one are side by side.
  test('stacks its stages when the room is narrow, whatever the width of the window', async ({
    page,
  }) => {
    await openKit(page, 'panels', { width: 1440 });
    const flow = (caption: string): Promise<string> =>
      specimen(page, caption)
        .locator('.ui-stage-tracker')
        .evaluate((element) => getComputedStyle(element).gridAutoFlow);

    expect(await flow('At the second stage')).toBe('column');
    expect(await flow('In a narrow room: the stages stack')).toBe('row');
  });

  // Break caught: a label column that is not 110px, or labels that are not muted.
  test('gives a description list a label column of 110px and muted labels', async ({ page }) => {
    await openKit(page, 'panels', { width: 1440 });
    const list = specimen(page, 'With a code, a badge and a fact not stated');
    const label = list.locator('dt').first();

    expect((await box(label)).width).toBeCloseTo(110, 0);
    expect(await label.evaluate((element) => getComputedStyle(element).color)).toBe(
      await resolvedColour(page, '--color-text-muted', 'color'),
    );
    await expect(list.getByText('Not recorded')).toBeVisible();
  });

  // Break caught: radii other than 12px for a panel and 16px for the page card.
  test('draws a panel with 12px corners and the page card with 16px', async ({ page }) => {
    await openKit(page, 'panels');
    const panel = specimen(page, 'A panel with a title and an action').locator(
      '[data-slot="card"]',
    );
    const card = specimen(page, 'The page card (16px)').locator('[data-slot="card"]');

    expect(await px(panel, 'border-top-left-radius')).toBe(12);
    expect(await px(card, 'border-top-left-radius')).toBe(16);
    expect(await panel.evaluate((element) => getComputedStyle(element).boxShadow)).toBe('none');
  });

  // Break caught: a figure that is not 22px in weight 700, or a label that is not small capitals; one that never reaches its figure, or that counts under
  // reduced motion.
  test('draws a figure at 22px bold with a small capital label, and counts up to the figure exactly', async ({
    page,
  }) => {
    await openKit(page, 'panels');
    const tile = specimen(page, 'A figure with a caption');
    const figure = tile.locator('.ui-stat-tile__value');

    expect(await px(figure, 'font-size')).toBe(22);
    expect(await figure.evaluate((element) => getComputedStyle(element).fontWeight)).toBe('700');
    const label = tile.locator('.ui-stat-tile__label');
    expect(await px(label, 'font-size')).toBeCloseTo(11.5, 1);
    expect(await label.evaluate((element) => getComputedStyle(element).textTransform)).toBe(
      'uppercase',
    );

    const counting = specimen(page, 'Counts up once');
    await expect(counting.locator('.ui-stat-tile__value')).toHaveText('248', { timeout: 5000 });
  });

  // Break caught: a figure that counts up (with a moving copy and a hidden final one) for a person who asked the system for less motion.
  test('shows the counted figure at once under reduced motion', async ({ page }) => {
    await openKit(page, 'panels', { reducedMotion: true });
    await expect(
      specimen(page, 'Counts up once').locator('.ui-stat-tile__value [aria-hidden="true"]'),
    ).toHaveCount(0);
    await expect(specimen(page, 'Counts up once').locator('.ui-stat-tile__value')).toHaveText(
      '248',
    );
  });

  // Break caught: a figure not stated drawn as 0.
  test('never draws a figure that was not stated as 0', async ({ page }) => {
    await openKit(page, 'panels');

    const missing = specimen(page, 'Not available');
    await expect(missing.locator('.ui-stat-tile__value')).not.toContainText(/\b0\b/);
    await expect(missing.getByText('Not available', { exact: true })).toBeAttached();
    await expect(
      specimen(page, 'Loading: a bar').locator('.ui-stat-tile__value'),
    ).not.toContainText(/\d/);
  });
});

test.describe('ActionMenu and Toast in a browser', () => {
  const trigger = (page: Page) =>
    specimen(page, 'An act that cannot be taken, and a destructive one').getByRole('button', {
      name: 'More actions for ACC-PR-7KQ2MZ',
    });

  // Break caught: a menu that a keyboard cannot open, move in, leave, or that gives focus to the wrong place.
  test('opens from the keyboard, lists the destructive act last, and Escape closes it and gives focus back', async ({
    page,
  }) => {
    await openKit(page, 'menus');

    await trigger(page).focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
    const names = await menu.getByRole('menuitem').allTextContents();
    expect(names[names.length - 1]).toBe('Cancel request');
    expect(
      await menu
        .getByRole('menuitem', { name: 'Cancel request' })
        .evaluate((element) => getComputedStyle(element).color),
    ).toBe(await resolvedColour(page, '--color-status-danger-foreground', 'color'));
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger(page)).toBeFocused();
  });

  // Break caught: an act that is greyed out and says nothing, or one that cannot be reached by the keyboard.
  test('gives the reason of an act that cannot be taken, on focus, and does nothing when it is chosen', async ({
    page,
  }) => {
    await openKit(page, 'menus');

    await trigger(page).focus();
    await page.keyboard.press('Enter');
    const escalate = page.getByRole('menuitem', { name: 'Escalate' });
    await page.keyboard.press('ArrowDown');
    await expect(escalate).toBeFocused();
    await expect(escalate.getByText('An approver decides this.')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(escalate).toHaveAttribute('aria-disabled', 'true');
  });

  // Break caught: a destructive act that runs without a question, or whose question does not start on the safe choice, or does not give focus back.
  test('asks before a destructive act, starts on Cancel, and gives focus back', async ({
    page,
  }) => {
    await openKit(page, 'menus');

    await trigger(page).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: 'Cancel request' }).click();
    const question = page.getByRole('alertdialog', { name: 'Cancel request ACC-PR-7KQ2MZ?' });
    await expect(question).toBeVisible();
    // The dismiss never repeats the act's verb (task R5.2, M3: the question is about cancelling a request, so its safe button is "Go back", not "Cancel").
    await expect(question.getByRole('button', { name: 'Go back', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(question).toBeHidden();
    await expect(trigger(page)).toBeFocused();
  });

  // Break caught: an open menu or its question that fails a rule only when it is open, in either theme.
  for (const scheme of ['light', 'dark'] as const) {
    test(`has no violation with the menu open, and with its question open, in the ${scheme} theme`, async ({
      page,
    }) => {
      await openKit(page, 'menus', { scheme });

      await trigger(page).click();
      await expect(page.getByRole('menu')).toBeVisible();
      // Radix hides the page behind a menu from assistive technology and holds focus in it; axe takes only a dialog for a modal, and reports the controls
      // behind as hidden but focusable. That one rule is off for the open menu, as in primitives.spec.ts.
      expect(await wcagViolations(page, { disable: ['aria-hidden-focus'] })).toEqual([]);
      await page.getByRole('menuitem', { name: 'Cancel request' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      expect(await wcagViolations(page)).toEqual([]);
    });
  }

  const toasts = (page: Page) => page.locator('[data-sonner-toast]');

  // Break caught: a toast that is not at the bottom right, whose disc is not 22px, or whose message is not drawn once.
  test('appears at the bottom right with a 22px disc and the message once', async ({ page }) => {
    await openKit(page, 'menus', { width: 1440 });

    await page.getByRole('button', { name: 'Success', exact: true }).click();
    const toast = page.locator('.ui-toast', { hasText: 'Request ACC-PR-7KQ2MZ confirmed.' });
    await expect(toast).toBeVisible();
    const disc = await box(toast.locator('.ui-toast__disc'));
    expect(Math.round(disc.width)).toBe(22);
    expect(Math.round(disc.height)).toBe(22);
    const at = await box(toast);
    const viewport = page.viewportSize();
    expect(at.x + at.width).toBeGreaterThan((viewport?.width ?? 0) - 60);
    expect(at.y + at.height).toBeGreaterThan((viewport?.height ?? 0) - 60);
    expect(at.x).toBeGreaterThan((viewport?.width ?? 0) / 2);
  });

  // Break caught: a code in a toast broken across two lines like a word ("ACC-MF-" over "Q92422"), which people read aloud on calls and copy: it is in its own
  // element, on one line (found by the screenshots).
  test('keeps a code in the message whole, on one line', async ({ page }) => {
    await openKit(page, 'menus', { width: 1440 });

    await page.getByRole('button', { name: 'With Undo' }).click();
    const code = page.locator('.ui-toast .ui-code', { hasText: 'ACC-MF-Q92422' });
    await expect(code).toBeVisible();

    expect(await code.evaluate((element) => element.getClientRects().length)).toBe(1);
  });

  // Break caught: a toast with an action that goes before the person can use it, one without that never goes, or one that cannot be dismissed.
  test('stays with an action until it is dismissed, and goes by itself without one', async ({
    page,
  }) => {
    await page.clock.install();
    await openKit(page, 'menus');

    await page.getByRole('button', { name: 'Success', exact: true }).click();
    await page.getByRole('button', { name: 'With Open' }).click();
    await expect(toasts(page)).toHaveCount(2);
    await page.clock.runFor(10_000);

    await expect(page.locator('.ui-toast', { hasText: 'confirmed.' })).toHaveCount(0);
    const kept = page.locator('.ui-toast', { hasText: 'Request ACC-PR-7KQ2MZ booked.' });
    await expect(kept).toBeVisible();
    await page.clock.runFor(120_000);
    await expect(kept).toBeVisible();
    await kept.getByRole('button', { name: 'Dismiss this message' }).click();
    await expect(kept).toHaveCount(0);
  });

  // Break caught: a toast that a keyboard cannot reach or use, or that takes focus from the page when it appears.
  test('appears without taking focus, is reached with Alt+T, and its action works from the keyboard', async ({
    page,
  }) => {
    await openKit(page, 'menus');
    const button = page.getByRole('button', { name: 'With Open' });

    await button.focus();
    await page.keyboard.press('Enter');
    await expect(toasts(page)).toHaveCount(1);
    await expect(button).toBeFocused();
    await page.keyboard.press('Alt+T');
    expect(await focusIn(page, '[data-sonner-toaster]')).toBe(true);
    // Sonner's list takes focus, and its toasts are in the Tab order: the toast itself, then its action.
    const open = page.getByRole('button', { name: 'Open', exact: true });
    for (let step = 0; step < 3; step += 1) {
      if (await open.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(open).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toasts(page)).toHaveCount(0);
  });

  // Break caught: two actions that squeeze the message into a few words beside them instead of standing under it, that a keyboard cannot reach in the order primary,
  // secondary, dismiss, that are not told apart (the secondary one is the quieter), or that leave the toast on the screen after one of them is used.
  test('has two actions under the message, told apart, reached from the keyboard in order, and either takes the toast away', async ({
    page,
  }) => {
    await openKit(page, 'menus', { width: 1440 });
    await page.getByRole('button', { name: 'With two actions' }).focus();
    await page.keyboard.press('Enter');
    const toast = page.locator('.ui-toast', { hasText: 'Request ACC-PR-4HT9WD booked.' });
    await expect(toast).toBeVisible();
    // Sonner slides a toast in: the boxes are read once it has arrived, or the message and the actions would be read at two moments of the slide.
    await settled(page);

    // Under the message and not beside it; the dismiss control is at the end of the toast, as it is with one action.
    const message = await box(toast.locator('.ui-toast__message'));
    const actions = await box(toast.locator('.ui-toast__actions'));
    const dismiss = toast.getByRole('button', { name: 'Dismiss this message' });
    expect(actions.y).toBeGreaterThanOrEqual(message.y + message.height - 1);
    expect((await box(dismiss)).x).toBeGreaterThan(actions.x + actions.width - 1);
    // The primary action is in the link colour, the secondary one in the quieter secondary text.
    const primary = toast.getByRole('button', { name: 'Open', exact: true });
    const secondary = toast.getByRole('button', { name: 'Book another', exact: true });
    expect(await colourOf(primary, 'color')).toBe(
      await resolvedColour(page, '--color-text-link', 'color'),
    );
    expect(await colourOf(secondary, 'color')).toBe(
      await resolvedColour(page, '--color-text-secondary', 'color'),
    );

    // The keyboard: Alt+T moves to the toasts, and the Tab order is the primary action, the secondary one, then dismiss.
    await page.keyboard.press('Alt+T');
    for (let step = 0; step < 3; step += 1) {
      if (await primary.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(primary).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(secondary).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dismiss).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(secondary).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toasts(page)).toHaveCount(0);

    // The primary action takes it away too.
    await page.getByRole('button', { name: 'With two actions' }).click();
    await expect(toast).toBeVisible();
    await primary.click();
    await expect(toasts(page)).toHaveCount(0);
  });

  // Break caught: a toast with two actions that goes before the person can use either (WCAG 2.2.1): any action keeps it until it is dismissed.
  test('stays with two actions until it is dismissed', async ({ page }) => {
    await page.clock.install();
    await openKit(page, 'menus');

    await page.getByRole('button', { name: 'With two actions' }).click();
    const kept = page.locator('.ui-toast', { hasText: 'Request ACC-PR-4HT9WD booked.' });
    await expect(kept).toBeVisible();
    await page.clock.runFor(120_000);
    await expect(kept).toBeVisible();
    await kept.getByRole('button', { name: 'Dismiss this message' }).click();
    await expect(kept).toHaveCount(0);
  });

  // Break caught: a toast that fails a rule in either theme, with an action showing, and with two.
  for (const scheme of ['light', 'dark'] as const) {
    test(`has no violation with toasts showing, in the ${scheme} theme`, async ({ page }) => {
      await openKit(page, 'menus', { scheme });
      await page.getByRole('button', { name: 'With Undo' }).click();
      await page.getByRole('button', { name: 'Danger', exact: true }).click();
      await page.getByRole('button', { name: 'With two actions' }).click();
      await expect(toasts(page)).toHaveCount(3);

      expect(await wcagViolations(page)).toEqual([]);
    });
  }
});

test.describe('ReorderList in a browser', () => {
  const stops = (page: Page) =>
    specimen(page, 'Four stops').getByRole('list', { name: 'Stops of the sample run' });
  const order = (page: Page) => stops(page).locator('.ui-code').allTextContents();

  // Break caught: a move that does not change the order, that loses the focus, or that jumps: it glides, and the glide is the layout animation of Motion.
  test('moves a stop, keeps focus on the button, and glides to the new place', async ({ page }) => {
    await openKit(page, 'lists');
    const down = stops(page).getByRole('button', { name: 'Move Stop 1, ACC-PR-7KQ2MZ down' });

    await down.focus();
    const sampled = await page.evaluate(async () => {
      const button = document.activeElement;
      if (!(button instanceof HTMLElement)) return null;
      const item = button.closest('li');
      const before = item?.getBoundingClientRect().top ?? 0;
      button.click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return { before, transform: item === null ? '' : getComputedStyle(item).transform };
    });

    expect(await order(page)).toEqual([
      'ACC-PR-4HT9WD',
      'ACC-PR-7KQ2MZ',
      'ACC-PR-2MX8RC',
      'ACC-PR-9WXH4T',
    ]);
    await expect(
      stops(page).getByRole('button', { name: 'Move Stop 2, ACC-PR-7KQ2MZ down' }),
    ).toBeFocused();
    // Mid-flight, the item is carried by a transform; once it has landed there is none.
    expect(sampled?.transform).not.toBe('none');
    await expect
      .poll(() =>
        stops(page)
          .locator('li')
          .first()
          .evaluate((element) => getComputedStyle(element).transform),
      )
      .toBe('none');
  });

  // Break caught: a glide under reduced motion.
  test('does not glide under reduced motion', async ({ page }) => {
    await openKit(page, 'lists', { reducedMotion: true });
    await stops(page).getByRole('button', { name: 'Move Stop 1, ACC-PR-7KQ2MZ down' }).focus();

    const transform = await page.evaluate(async () => {
      const button = document.activeElement;
      if (!(button instanceof HTMLElement)) return null;
      const item = button.closest('li');
      button.click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return item === null ? null : getComputedStyle(item).transform;
    });

    expect(transform).toBe('none');
    expect(await order(page)).toEqual([
      'ACC-PR-4HT9WD',
      'ACC-PR-7KQ2MZ',
      'ACC-PR-2MX8RC',
      'ACC-PR-9WXH4T',
    ]);
  });
});

test.describe('StatusBadge, CountBadge and Avatar in a browser', () => {
  // Break caught: a badge without its dot, a dot that is not a 6px circle in the colour of its words, or a pair drawn in colours other than its tokens (a hand-picked colour).
  test('draws each of the five pairs in the colours of its tokens, with a 6px round dot', async ({
    page,
  }) => {
    await openKit(page, 'badges');
    const pairs = specimen(page, 'The five pairs');

    for (const [pair, token] of [
      ['waiting', 'warning'],
      ['success', 'success'],
      ['info', 'info'],
      ['neutral', 'neutral'],
      ['danger', 'danger'],
    ] as const) {
      const badge = pairs.locator(`.ui-status-badge--${pair}`);
      await expect(badge, pair).toHaveCount(1);
      const foreground = await resolvedColour(page, `--color-status-${token}-foreground`, 'color');
      expect(await colourOf(badge, 'color'), pair).toBe(foreground);
      expect(await colourOf(badge, 'backgroundColor'), pair).toBe(
        await resolvedColour(page, `--color-status-${token}-background`, 'backgroundColor'),
      );
      const dot = badge.locator('.ui-status-badge__dot');
      const found = await box(dot);
      expect([Math.round(found.width), Math.round(found.height)], pair).toEqual([6, 6]);
      expect(await colourOf(dot, 'backgroundColor'), pair).toBe(foreground);
      expect(await px(dot, 'border-top-left-radius'), pair).toBeGreaterThanOrEqual(3);
    }
  });

  // Break caught: a variant of the count drawn in other colours than the ones named for it: strong is the primary action's pair, on-crimson is white at 18% on the crimson, and a 0 that was
  // read has no fill in either.
  test('draws strong as Ink with a white figure and on-crimson as white at 18%, and a 0 without a fill', async ({
    page,
  }) => {
    await openKit(page, 'badges');
    const strong = specimen(page, 'Strong, for the current view').locator('.ui-count-badge');
    expect(await colourOf(strong.nth(1), 'backgroundColor')).toBe(
      await resolvedColour(page, '--color-action-primary', 'backgroundColor'),
    );
    expect(await colourOf(strong.nth(1), 'color')).toBe(
      await resolvedColour(page, '--color-action-primary-text', 'color'),
    );
    expect(await colourOf(strong.nth(0), 'backgroundColor')).toBe('rgba(0, 0, 0, 0)');

    const onCrimson = specimen(page, 'On crimson').locator('.ui-count-badge');
    expect(await colourOf(onCrimson.first(), 'backgroundColor')).toBe(
      await resolvedColour(page, '--shell-active-badge', 'backgroundColor'),
    );
    expect(await colourOf(onCrimson.first(), 'color')).toBe(
      await resolvedColour(page, '--shell-active-text', 'color'),
    );
    expect(await colourOf(onCrimson.nth(1), 'backgroundColor')).toBe('rgba(0, 0, 0, 0)');
  });

  // Break caught: an avatar that is a circle, in the muted text colour that does not read on its ground (4.22:1), or of a size other than 24, 32 and 40px; and a picture that
  // never replaces the initials once it has loaded.
  test('draws the initials in text.secondary on surface.selected, in an 8px tile of 24, 32 and 40px', async ({
    page,
  }) => {
    await openKit(page, 'badges');
    const sizes = specimen(page, 'Sizes: 24, 32 and 40px').locator('.ui-avatar');
    const found: number[][] = [];
    for (const avatar of await sizes.all()) {
      const at = await box(avatar);
      found.push([Math.round(at.width), Math.round(at.height)]);
    }
    expect(found).toEqual([
      [24, 24],
      [32, 32],
      [40, 40],
    ]);

    expect(await px(sizes.nth(1), 'border-top-left-radius')).toBe(8);
    const fallback = sizes.nth(1).locator('.ui-avatar__fallback');
    expect(await colourOf(fallback, 'backgroundColor')).toBe(
      await resolvedColour(page, '--color-surface-selected', 'backgroundColor'),
    );
    expect(await colourOf(fallback, 'color')).toBe(
      await resolvedColour(page, '--color-text-secondary', 'color'),
    );

    await expect(specimen(page, 'A picture, once it has loaded').locator('img')).toHaveCount(2);
  });
});

test.describe('EmptyState v2, Skeleton v2 and LoadingRow in a browser', () => {
  // Break caught: a motif that is not a 10px square of the brand crimson, an all-clear that does not read as good news, or an empty state drawn in a frame of its own.
  test('draws a 10px crimson square, and the all-clear title in the success colour, with no frame', async ({
    page,
  }) => {
    await openKit(page, 'states');
    const empty = specimen(page, 'Empty: nothing yet, with the next step').locator('.ui-empty-v2');
    const motif = empty.locator('.ui-empty-v2__motif');
    const at = await box(motif);
    expect([Math.round(at.width), Math.round(at.height)]).toEqual([10, 10]);
    expect(await colourOf(motif, 'backgroundColor')).toBe(
      await resolvedColour(page, '--color-brand-default', 'backgroundColor'),
    );
    expect(await px(empty, 'border-top-width')).toBe(0);

    const clear = specimen(page, 'All-clear: worked to nothing').locator('.ui-empty-v2__title');
    expect(await colourOf(clear, 'color')).toBe(
      await resolvedColour(page, '--color-status-success-foreground', 'color'),
    );
  });

  // Break caught: a placeholder that pulses for someone who asked for no motion, or one that does not pulse for someone who did not.
  for (const reduced of [false, true]) {
    test(`pulses the bars of a loading card only where motion is welcome${reduced ? ' (it does not under reduced motion)' : ''}`, async ({
      page,
    }) => {
      await openKit(page, 'states', { reducedMotion: reduced });
      const bar = specimen(page, 'A card with a title and three lines')
        .locator('.ui-skeleton-bar')
        .first();

      const running = await bar.evaluate((element) => element.getAnimations().length);

      if (reduced) expect(running).toBe(0);
      else expect(running).toBeGreaterThan(0);
    });
  }

  // Break caught: loading rows of a height of their own, so that the table jumps when its rows arrive.
  test('keeps the height of a row while the rows load', async ({ page }) => {
    await openKit(page, 'states');
    const queue = specimen(page, "The queue's table while it loads");
    const loading = queue.getByRole('table', { name: 'Pickup requests, loading' });
    const loaded = queue.getByRole('table', { name: 'Pickup requests, loaded' });

    const loadingRow = await box(loading.locator('tbody tr').first());
    const loadedRow = await box(loaded.locator('tbody tr').first());

    expect(Math.round(loadingRow.height)).toBe(Math.round(loadedRow.height));
  });
});

test.describe('Tooltip, Popover and Dialog in a browser', () => {
  const tooltip = (page: Page) => page.locator('[data-slot="tooltip-content"]');
  const confirm = (page: Page) =>
    specimen(page, 'A hint on a button').getByRole('button', { name: 'Confirm the request' });

  // Break caught: a tooltip that is there at once under the pointer (it flickers over what the pointer crosses), that never comes by keyboard focus, or that stays after Escape. The wait
  // is measured inside the page, from the pointer event to the tooltip's being drawn, so that the time the test takes to ask does not count.
  test('appears after 300ms under the pointer, at once on keyboard focus, and goes with Escape', async ({
    page,
  }) => {
    await openKit(page, 'overlays');
    const words = 'Tells the vendor that the hub has confirmed this pickup.';

    const waited = await confirm(page).evaluate(async (element) => {
      const start = performance.now();
      element.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }),
      );
      while (document.querySelector('[data-slot="tooltip-content"]') === null) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return performance.now() - start;
    });
    expect(waited).toBeGreaterThanOrEqual(290);
    await page.keyboard.press('Escape');
    await expect(tooltip(page)).toHaveCount(0);

    await confirm(page).focus();
    await expect(tooltip(page)).toContainText(words);
    await page.keyboard.press('Escape');
    await expect(tooltip(page)).toHaveCount(0);
    await expect(confirm(page)).toBeFocused();
  });

  // Break caught: a tooltip that stands other than 8px from what it names, or without the one floating shadow.
  test('stands 8px above its button on the floating shadow', async ({ page }) => {
    await openKit(page, 'overlays');

    await confirm(page).focus();
    await expect(tooltip(page)).toBeVisible();

    // Measured once the tooltip has finished coming in (it slides and grows into place): its animations are done, and the position the engine computes for it has been applied.
    await animationsDone(tooltip(page));
    await expect
      .poll(async () => {
        const button = await box(confirm(page));
        const hint = await box(tooltip(page));
        return Math.round(button.y - (hint.y + hint.height));
      })
      .toBe(8);
    expect(await tooltip(page).evaluate((element) => getComputedStyle(element).boxShadow)).toBe(
      await resolvedShadow(page, '--shadow-floating'),
    );
  });

  const service = (page: Page) =>
    specimen(page, 'Opened from a button').getByRole('button', { name: 'Service date' });

  // Break caught: a popover that a keyboard cannot open, that does not take focus in, that stands other than 8px below its button or without the floating shadow, or that does not give
  // focus back on Escape.
  test('opens from the keyboard, stands 8px below its button, and Escape gives focus back', async ({
    page,
  }) => {
    await openKit(page, 'overlays');
    await service(page).focus();

    await page.keyboard.press('Enter');
    const popover = page.getByRole('dialog', { name: 'Choose a service date' });
    await expect(popover).toBeVisible();

    expect(await focusIn(page, '[data-slot="popover-content"]')).toBe(true);
    // Measured once the popover has finished coming in: its animations are done, and the position the engine computes for it has been applied.
    await animationsDone(popover);
    await expect
      .poll(async () => {
        const button = await box(service(page));
        const panel = await box(popover);
        return Math.round(panel.y - (button.y + button.height));
      })
      .toBe(8);
    expect(await popover.evaluate((element) => getComputedStyle(element).boxShadow)).toBe(
      await resolvedShadow(page, '--shadow-floating'),
    );
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(service(page)).toBeFocused();
  });

  // Break caught: a popover opened inside a dialog that is drawn under it (the page behind a modal dialog cannot be reached), or whose Escape closes the dialog with it.
  test('opens inside a dialog, drawn into it, and Escape closes only the popover', async ({
    page,
  }) => {
    await openKit(page, 'overlays');
    await specimen(page, 'A dialog with a form')
      .getByRole('button', { name: 'Add a note' })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Add a note' });
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: 'Choose a hub' }).click();
    const popover = page.getByRole('dialog', { name: 'Choose a hub for the note' });
    await expect(popover).toBeVisible();
    await expect(page.locator('dialog [data-slot="popover-content"]')).toHaveCount(1);
    await expect(popover.getByText('Tema')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(dialog).toBeVisible();
  });

  // Break caught: an open tooltip, popover or dialog that fails a rule only when it is open, in either theme.
  for (const scheme of ['light', 'dark'] as const) {
    test(`has no violation with a tooltip, a popover and a dialog open, in the ${scheme} theme`, async ({
      page,
    }) => {
      await openKit(page, 'overlays', { scheme });

      await confirm(page).focus();
      await expect(tooltip(page)).toBeVisible();
      expect(await wcagViolations(page)).toEqual([]);

      await service(page).click();
      await expect(page.getByRole('dialog', { name: 'Choose a service date' })).toBeVisible();
      expect(await wcagViolations(page)).toEqual([]);
      await page.keyboard.press('Escape');

      await specimen(page, 'A dialog with a form')
        .getByRole('button', { name: 'Add a note' })
        .click();
      await expect(page.getByRole('dialog', { name: 'Add a note' })).toBeVisible();
      expect(await wcagViolations(page)).toEqual([]);
    });
  }
});

test.describe('the composed examples in a browser', () => {
  // Break caught: a queue workspace whose parts do not work together in a page: views, the table, the record beside it, focus.
  test('the queue: the views narrow the rows, a row opens the record beside the table, and Escape gives focus back', async ({
    page,
  }) => {
    await openKit(page, 'example-queue', { width: 1440 });
    const table = page.getByRole('table', { name: 'Pickup requests' });

    const all = await table.locator('tbody tr').count();
    await page.getByRole('tab', { name: /^Cancelled/ }).click();
    expect(await table.locator('tbody tr').count()).toBeLessThan(all);
    await page.getByRole('tab', { name: /^All/ }).click();

    const row = table.getByRole('button', { name: /^Open ACC-PR-7KQ2MZ/ });
    await row.click();
    const panel = page.getByRole('dialog', { name: 'ACC-PR-7KQ2MZ' });
    await expect(panel).toBeVisible();
    // Beside the table, not over it: the panel is to the right of the table's card (the table scrolls inside the card, so the card is the box to compare).
    const card = page.locator('.ui-queue-workspace__main');
    expect((await box(panel)).x).toBeGreaterThanOrEqual(
      (await box(card)).x + (await box(card)).width - 1,
    );
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(row).toBeFocused();
  });

  // Break caught: a table whose square corners are drawn over the rounded corners of its card (the card does not cut what runs to its edges), or a date broken in the middle
  // where the screen marked it to stay on a line, or a cell that cannot wrap (the review of 5edada2, M5: a cell wraps at its words, and what a screen marks stays on one line).
  test('the queue cuts its table to the corners of its card, keeps a marked cell on one line and lets another wrap', async ({
    page,
  }) => {
    await openKit(page, 'example-queue', { width: 1440 });
    const card = page.locator('.ui-queue-workspace__main [data-slot="card"]');
    // `clip`, not `hidden`: a box that is `hidden` is a scroll container, which pins a sticky bar inside it to a box that never scrolls (task R5.2, M12).
    expect(await card.evaluate((element) => getComputedStyle(element).overflow)).toBe('clip');
    // What the card cuts must not be the focus ring of the box that scrolls (it takes focus, so that the rows off to the side can be reached): the ring is drawn
    // inside the box, where nothing cuts it.
    const scroller = page.getByRole('region', { name: 'Pickup requests' });
    await scroller.focus();
    expect(await px(scroller, 'outline-width')).toBe(2);
    expect(await px(scroller, 'outline-offset')).toBe(-2);

    // The cells of a row, after the box that chooses it and the state: the service date.
    const date = page
      .getByRole('table', { name: 'Pickup requests' })
      .locator('tbody tr')
      .first()
      .getByRole('cell', { name: 'Mon 9 Nov 2026' });
    // The cell wraps at its words; the date is marked, so its words stay on one line: one line of the table's text, whatever the row's height.
    expect(await date.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe('normal');
    const words = date.getByText('Mon 9 Nov 2026');
    expect(await words.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe('nowrap');
    expect(
      await words.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getClientRects().length;
      }),
    ).toBe(1);
  });

  // Break caught: a panel that narrows the table below 40rem and leaves it a table that scrolls (the template draws cards then), or a record that is opened from a card and does
  // not give focus back to the row's button once the panel closes and the table is drawn again (the button that was pressed is gone with the layout it was in).
  test('the queue becomes cards when the panel narrows the room, and gives focus back to the row when the panel closes', async ({
    page,
  }) => {
    await openKit(page, 'example-queue', { width: 1440 });
    await page
      .getByRole('table', { name: 'Pickup requests' })
      .getByRole('button', { name: /^Open ACC-PR-7KQ2MZ/ })
      .click();
    await expect(page.getByRole('dialog', { name: 'ACC-PR-7KQ2MZ' })).toBeVisible();
    // The showcase's page is 66rem wide, so the table's own box is under 40rem beside the panel: the rows are cards, with the same button each.
    await expect(page.getByRole('table', { name: 'Pickup requests' })).toHaveCount(0);
    await expect(page.locator('.ui-queue-workspace [data-row-id]').first()).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'ACC-PR-7KQ2MZ' })).toBeHidden();
    await expect(page.getByRole('table', { name: 'Pickup requests' })).toBeVisible();
    await expect(
      page
        .getByRole('table', { name: 'Pickup requests' })
        .getByRole('button', { name: /^Open ACC-PR-7KQ2MZ/ }),
    ).toBeFocused();
  });

  // Break caught: a queue workspace that makes the page of a tablet or a phone scroll sideways, because its table does not scroll inside its own box.
  test('the queue fits 1440, 768 and 390px with the table scrolling inside its box', async ({
    page,
  }) => {
    for (const width of [1440, 768, 390]) {
      await openKit(page, 'example-queue', { width });
      expect(await overflow(page), `${String(width)}px`).toBeLessThanOrEqual(0);
    }
  });

  // Break caught: a record page whose two columns do not become one on a narrow screen.
  test('the record page keeps its two columns at 1440px and one at 390px', async ({ page }) => {
    await openKit(page, 'example-record', { width: 1440 });
    const main = await box(page.getByRole('heading', { level: 2, name: 'Pickup' }));
    const side = await box(page.getByRole('heading', { level: 2, name: 'Sender' }));
    expect(side.x).toBeGreaterThan(main.x + 200);

    await openKit(page, 'example-record', { width: 390 });
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const narrowMain = await box(page.getByRole('heading', { level: 2, name: 'Pickup' }));
    const narrowSide = await box(page.getByRole('heading', { level: 2, name: 'Sender' }));
    expect(narrowSide.y).toBeGreaterThan(narrowMain.y);
  });

  // Break caught: a form that checks nothing in place, sends without the review, loses what was typed when the review is looked at, or has a success that is only words.
  test('the task form tells each field’s error in place, reviews before it sends and says Open and Book another', async ({
    page,
  }) => {
    await openKit(page, 'example-form', { width: 1440 });
    const name = page.getByRole('textbox', { name: /^Name/ });
    await page.getByRole('button', { name: 'Review the booking' }).click();
    await expect(page.getByText('Enter the sender’s name.')).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Review' })).toHaveCount(0);

    await name.fill('Ama Mensah');
    await page.getByRole('textbox', { name: /^Phone/ }).fill('+233200000000');
    await page.getByRole('textbox', { name: /^Packages/ }).fill('3');
    await page.getByRole('button', { name: 'Review the booking' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Review' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'The sender' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Book the pickup' })).toBeVisible();

    await page.getByRole('button', { name: 'Go back and change' }).click();
    await expect(name).toHaveValue('Ama Mensah');
    await page.getByRole('button', { name: 'Review the booking' }).click();
    await page.getByRole('button', { name: 'Book the pickup' }).click();

    const toast = page.locator('.ui-toast', { hasText: 'Sample pickup booked.' });
    await expect(toast.getByRole('button', { name: 'Open' })).toBeVisible();
    await toast.getByRole('button', { name: 'Book another' }).click();
    await expect(name).toHaveValue('');
  });

  // Break caught: a refusal drawn away from its row, a stale row dropped, a total that was not stated drawn as 0, or a tablet layout with no way to reach the run.
  test('the builder puts a refusal and a stale flag on their rows, keeps the rows, and reaches the run on a tablet', async ({
    page,
  }) => {
    await openKit(page, 'example-builder', { width: 1440 });
    // In the showcase the pool's own box is under 40rem beside the run, so its rows are cards: the boxes are the same ones.
    const pool = page.locator('.ui-builder__pool');
    await pool.getByRole('checkbox', { name: 'Choose ACC-PR-7KQ2MZ' }).check();
    await pool.getByRole('checkbox', { name: 'Choose ACC-PR-3NP6VB' }).check();
    const run = page.getByRole('list', { name: 'The requests chosen, in order' });
    await expect(run.getByRole('listitem')).toHaveCount(2);
    const stale = run.getByRole('listitem').filter({ hasText: 'ACC-PR-3NP6VB' });
    await expect(stale.getByText('It is no longer waiting for a manifest.')).toBeVisible();
    await expect(page.getByText('Not recorded')).toBeVisible();

    await page.getByRole('button', { name: 'Create the manifest' }).click();
    const refused = run.getByRole('listitem').filter({ hasText: 'ACC-PR-7KQ2MZ' });
    await expect(refused.getByText('Another manifest holds this request.')).toBeVisible();
    await expect(run.getByRole('listitem')).toHaveCount(2);
    // At 1440px the run is beside the pool, so there is nothing to jump to.
    await expect(page.getByRole('button', { name: /^Go to the run/ })).toBeHidden();

    await page.getByRole('button', { name: 'Remove ACC-PR-7KQ2MZ from the choice' }).click();
    await expect(run.getByRole('listitem')).toHaveCount(1);
    await expect(page.getByText('Another manifest holds this request.')).toHaveCount(0);

    await openKit(page, 'example-builder', { width: 768 });
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: /^Go to the run/ }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'The run' })).toBeFocused();
  });

  // Break caught (WCAG 1.4.4): a template that reads the window's width where it should read its own room. A media query's rem is the browser's own and does not see text enlarged through the
  // root's size, so a form beside its 22rem rail, or a table and a panel, would be crushed to a strip at 200% text on a laptop; a container query counts the enlarged text.
  for (const group of ['example-form', 'example-record', 'example-builder'] as const) {
    test(`${group} keeps its room at 200% text on a laptop: no sideways scrolling, no field squeezed to a strip`, async ({
      page,
    }) => {
      await openKit(page, group, { width: 1280 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });

      expect(await overflow(page)).toBeLessThanOrEqual(0);
      // The narrowest control of the page is wider than a word's width: nothing is a strip.
      const narrowest = await page.evaluate(() => {
        const widths = [
          ...document.querySelectorAll<HTMLElement>('main input, main select, main textarea'),
        ]
          .filter(
            (element) =>
              element.getClientRects().length > 0 &&
              element.getAttribute('type') !== 'checkbox' &&
              element.getAttribute('type') !== 'radio',
          )
          .map((element) => element.getBoundingClientRect().width);
        return widths.length === 0 ? 1000 : Math.min(...widths);
      });
      expect(narrowest).toBeGreaterThan(120);
    });
  }

  // Break caught: a hub-floor task whose targets are smaller than 56px on the tablet, or one that shows the sender's declared count before the count is sent.
  test('the tablet blind count has 56px rows and targets, and shows no declared count', async ({
    page,
  }) => {
    await openKit(page, 'example-count', { width: 768 });
    const rows = page.getByRole('table', { name: 'Parcels to count' }).locator('tbody tr');

    // A row is as tall as its density, or as its tallest control with a little air: here a row holds a 56px control, 4px above and below it, and the 1px
    // separator (the rows of the touch density alone are exactly 56px: the data page measures them).
    const rowHeight = (await box(rows.first())).height;
    expect(rowHeight).toBeGreaterThanOrEqual(56);
    expect(rowHeight).toBeLessThanOrEqual(66);
    for (const control of [
      page.getByRole('button', { name: 'One more parcel from Sample Fabrics Ltd' }),
      page.getByRole('button', { name: 'One fewer parcel from Sample Fabrics Ltd' }),
      page.getByRole('textbox', { name: 'Parcels counted from Sample Fabrics Ltd' }),
      page.getByRole('button', { name: 'Send the count' }),
      page.getByRole('button', { name: 'Save and come back' }),
    ]) {
      const found = await box(control);
      expect(found.height).toBeGreaterThanOrEqual(55.5);
      expect(found.width).toBeGreaterThanOrEqual(55.5);
    }
    await expect(page.getByText(/declared/i)).toHaveCount(0);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  // Break caught: a count that can be sent with a line not counted (the officer would send a count that is not whole), or never enabled once every line is.
  test('the tablet blind count sends only when every line is counted', async ({ page }) => {
    await openKit(page, 'example-count', { width: 768 });
    const send = page.getByRole('button', { name: 'Send the count' });

    await expect(send).toBeDisabled();
    for (const name of ['Sample Fabrics Ltd', 'Sample Bakery', 'Sample Pharmacy', 'Sample Books']) {
      await page.getByRole('textbox', { name: `Parcels counted from ${name}` }).fill('3');
    }
    await expect(send).toBeEnabled();
    await send.click();
    await expect(page.locator('.ui-toast', { hasText: 'Your count was sent.' })).toBeVisible();
  });
});

/**
 * The browser proof of task R5.2, M9: every page of the kit on the narrowest screen with the largest text, and under forced colours. The kit's pages have the scan of
 * WCAG 2.2 in both themes above; these are the conditions that scan does not make.
 */
test.describe('the kit on a 320px screen with the text at 200%: WCAG 1.4.4 and 1.4.10', () => {
  const enlarge = (page: Page) =>
    page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });

  // Break caught: a component that is wider than the narrowest screen, as it is or with the text twice as large (a code, a badge or a row that does not wrap, a width in
  // pixels), which scrolls the whole page sideways: found in the record's title, a description value, a stop in a list and a long status.
  for (const group of GROUPS) {
    test(`the ${group} page does not scroll sideways, and has no violation, at 200%`, async ({
      page,
    }) => {
      const seen = await openKit(page, group, { width: 320, height: 640 });
      expect(await overflow(page), 'at 100%').toBeLessThanOrEqual(0);

      await enlarge(page);
      expect(await overflow(page), 'at 200%').toBeLessThanOrEqual(0);
      expect(await wcagViolations(page)).toEqual([]);
      expect(seen.problems).toEqual([]);
    });
  }

  // Break caught: a size written in pixels, which leaves a row, a tab or a button as it was when the text is enlarged, so that the larger words are cut or crowd their box
  // (WCAG 1.4.4).
  test('grows a row, a tab, a chip and a button with the text', async ({ page }) => {
    await openKit(page, 'data', { width: 1440, height: 900 });
    const row = specimen(page, 'Single line, 36px rows').locator('tbody tr').first();
    const rowBefore = (await box(row)).height;
    await openKit(page, 'header', { width: 1440, height: 900 });
    const tab = page.locator('.ui-view-tabs__tab').first();
    const chip = page.locator('.ui-filter-bar__chip').first();
    const tabBefore = (await box(tab)).height;
    const chipBefore = (await box(chip)).height;

    await enlarge(page);

    expect((await box(tab)).height, 'a tab').toBeGreaterThanOrEqual(tabBefore * 1.6);
    expect((await box(chip)).height, 'a chip').toBeGreaterThanOrEqual(chipBefore * 1.6);
    await openKit(page, 'data', { width: 1440, height: 900 });
    await enlarge(page);
    expect(
      (await box(specimen(page, 'Single line, 36px rows').locator('tbody tr').first())).height,
      'a row',
    ).toBeGreaterThanOrEqual(rowBefore * 1.6);
  });

  // Break caught: an open menu, popover, panel or toast wider than the screen, or pushed off its edge, when the text is large: what opens is part of the reflow. Motion is
  // reduced, so that each box is measured where it rests and not part-way through its entrance.
  test('keeps the menu, the filter popover, the side panel as a sheet and a toast inside the screen', async ({
    page,
  }) => {
    const inside = async (locator: Locator, what: string) => {
      const found = await box(locator);
      expect(found.x, `${what}: left edge`).toBeGreaterThanOrEqual(-0.5);
      expect(found.x + found.width, `${what}: right edge`).toBeLessThanOrEqual(320.5);
    };

    await openKit(page, 'menus', { width: 320, height: 640, reducedMotion: true });
    await enlarge(page);
    await page
      .getByRole('button', { name: 'More actions for ACC-PR-7KQ2MZ' })
      .first()
      .scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'More actions for ACC-PR-7KQ2MZ' }).first().click();
    await inside(page.getByRole('menu'), 'the menu');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Success', exact: true }).click();
    await inside(page.locator('.ui-toast').first(), 'the toast');
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await openKit(page, 'header', { width: 320, height: 640, reducedMotion: true });
    await enlarge(page);
    const filter = specimen(page, 'Three filters, with Clear all').getByRole('button', {
      name: 'Filter',
      exact: true,
    });
    await filter.scrollIntoViewIfNeeded();
    await filter.click();
    await inside(page.getByRole('dialog', { name: 'Filter' }), 'the filter popover');
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await openKit(page, 'panels', { width: 320, height: 640, reducedMotion: true });
    await enlarge(page);
    const row = specimen(page, 'Beside a list of sample requests').getByRole('button', {
      name: 'Open ACC-PR-7KQ2MZ',
    });
    await row.scrollIntoViewIfNeeded();
    await row.click();
    await inside(page.getByRole('dialog', { name: 'ACC-PR-7KQ2MZ' }), 'the sheet');
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
});

test.describe('the kit under forced colours: a fill is never the only thing that draws a surface or tells a state', () => {
  test.skip(
    ({ browserName }) => browserName === 'webkit',
    'Playwright cannot emulate forced colours in WebKit; the rules are held by the stylesheets and the token guard.',
  );

  /** What a system colour resolves to in this page (as a background, which is what a fill is drawn in). */
  const system = (page: Page, name: 'Highlight' | 'CanvasText' | 'Canvas'): Promise<string> =>
    page.evaluate((value) => {
      const probe = document.createElement('span');
      probe.style.background = value;
      probe.style.color = value;
      document.body.append(probe);
      const resolved = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return resolved;
    }, name);

  /** Whether an element draws an edge of its own: a border on a side, or an outline. A shadow is not one: forced colours drop it. */
  const edged = (locator: Locator): Promise<boolean> =>
    locator.evaluate((element) => {
      const style = getComputedStyle(element);
      const border = ['Top', 'Right', 'Bottom', 'Left'].some(
        (side) =>
          parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 &&
          style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== 'none',
      );
      return border || (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0);
    });

  /**
   * The classes of the kit on the page, each with whether its first element is a fill (a background that is not its parent's) and draws an edge. Read in the normal colours
   * and again in forced colours on the same page, a surface that was drawn by its fill alone is the one that has lost its edge.
   */
  const surfaces = (page: Page) =>
    page.evaluate(() => {
      const found: Record<string, { filled: boolean; edged: boolean }> = {};
      const transparent = (colour: string) =>
        colour === 'transparent' || /^rgba\(.*,\s*0\)$/.test(colour) || /\/\s*0\)$/.test(colour);
      for (const element of document.querySelectorAll('[class*="ui-"]')) {
        const at = element.getBoundingClientRect();
        if (at.width < 6 || at.height < 6) continue;
        const style = getComputedStyle(element);
        const parent = element.parentElement ? getComputedStyle(element.parentElement) : null;
        const filled =
          !transparent(style.backgroundColor) && style.backgroundColor !== parent?.backgroundColor;
        const border = ['top', 'right', 'bottom', 'left'].some(
          (side) =>
            parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0 &&
            style.getPropertyValue(`border-${side}-style`) !== 'none',
        );
        const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
        for (const name of String(element.getAttribute('class')).split(/\s+/)) {
          if (name.startsWith('ui-') && !(name in found))
            found[name] = { filled, edged: border || outline };
        }
      }
      return found;
    });

  /**
   * Fills that are not surfaces of their own: the scroller sits inside the table's frame, which has the edge; the header of the table is a `thead`, whose cells carry the
   * rule under it; the dot of a badge is a mark, which the test of the badge holds to a system colour.
   */
  const NOT_A_SURFACE = new Set([
    'ui-data-table__scroller',
    'ui-data-table__head',
    'ui-status-badge__dot',
  ]);

  // Break caught: a component drawn by its fill alone (a tile on a tinted ground, a chip, a dot), which forced colours replace with the page's own ground, so that it has no
  // boundary and no mark at all. Every filled class of every page is read in the normal colours and again in forced colours, so that a new component is held too.
  for (const group of GROUPS) {
    test(`the ${group} page keeps an edge or an outline on every fill`, async ({ page }) => {
      await openKit(page, group, { width: 1440, height: 900, reducedMotion: true });
      const before = await surfaces(page);
      await page.emulateMedia({ forcedColors: 'active' });
      expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);
      const after = await surfaces(page);

      const lost = Object.entries(before)
        .filter(([name, mark]) => mark.filled && !NOT_A_SURFACE.has(name))
        .filter(([name]) => after[name] !== undefined && !after[name].edged)
        .map(([name]) => name);

      expect(lost).toEqual([]);
    });
  }

  // Break caught: a status told by a dot that forced colours erase (a `currentcolor` background becomes the page's ground), or a badge with no border.
  test('keeps the dot and the border of a status badge', async ({ page }) => {
    await openKit(page, 'badges', { forcedColors: true });
    const badge = page.locator('.ui-status-badge').first();

    expect(await edged(badge)).toBe(true);
    expect(await colourOf(badge.locator('.ui-status-badge__dot'), 'backgroundColor')).toBe(
      await system(page, 'CanvasText'),
    );
  });

  // Break caught: the current view told by an underline that is a fill (a pseudo-element's background, which forced colours drop), or the current stage by a bar of the
  // colour of the others.
  test('tells the current view and the current stage by a system colour', async ({ page }) => {
    await openKit(page, 'header', { forcedColors: true });
    const current = page.locator('.ui-view-tabs__tab[data-state="active"]').first();
    const other = page.locator('.ui-view-tabs__tab:not([data-state="active"])').first();
    const highlight = await system(page, 'Highlight');
    expect(await current.evaluate((element) => getComputedStyle(element).borderBottomColor)).toBe(
      highlight,
    );
    expect(await other.evaluate((element) => getComputedStyle(element).borderBottomColor)).not.toBe(
      highlight,
    );

    await openKit(page, 'panels', { forcedColors: true });
    const bar = page
      .locator('.ui-stage-tracker__stage[data-state="current"] .ui-stage-tracker__bar')
      .first();
    expect(await colourOf(bar, 'backgroundColor')).toBe(highlight);
    expect(await edged(bar)).toBe(true);
  });

  // Break caught: a chosen row told by its tint alone, a bar of acts with no boundary over the rows, or an item of a menu that the keyboard is on but that is not drawn.
  test('tells a chosen row, the bar of acts and the item a menu is on', async ({ page }) => {
    await openKit(page, 'data', { forcedColors: true, width: 1440, height: 900 });
    const two = specimen(page, 'Two lines (a code over a name)');
    await two.getByRole('checkbox', { name: 'Select ACC-PR-4HT9WD' }).check();
    const chosen = two.locator('tr[data-state="selected"]').first();
    expect(await edged(chosen)).toBe(true);
    // The row's primitive transitions its colours (`transition-colors` names the outline's), so the outline of a chosen row fades in over `motion.fast`: a read in its first frames is the colour it came from
    // (black, in the hosted Firefox run of 18 November 2026), and the colour it settles on is what is asked. The same goes for the item a menu is on below.
    await animationsDone(chosen);
    expect(await chosen.evaluate((element) => getComputedStyle(element).outlineColor)).toBe(
      await system(page, 'Highlight'),
    );
    expect(await edged(two.getByRole('group', { name: 'Actions for the chosen rows' }))).toBe(true);

    await openKit(page, 'menus', { forcedColors: true });
    await page.getByRole('button', { name: 'More actions for ACC-PR-7KQ2MZ' }).first().focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    const item = page.getByRole('menuitem', { name: 'Escalate' });
    await expect(item).toBeFocused();
    await animationsDone(item);
    const background = await colourOf(item, 'backgroundColor');
    expect(
      (await edged(item)) || background === (await system(page, 'Highlight')),
      'the item the menu is on is drawn',
    ).toBe(true);
  });

  // Break caught: a menu, a popover, a panel or a toast that is a card by its fill and its shadow alone, which forced colours drop: it would float over the page with no edge.
  test('draws an edge on the menu, the popover, the panel and the toast', async ({ page }) => {
    await openKit(page, 'menus', { forcedColors: true });
    await page.getByRole('button', { name: 'More actions for ACC-PR-7KQ2MZ' }).first().click();
    expect(await edged(page.getByRole('menu'))).toBe(true);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Success', exact: true }).click();
    expect(await edged(page.locator('.ui-toast').first())).toBe(true);

    await openKit(page, 'header', { forcedColors: true });
    await specimen(page, 'Three filters, with Clear all')
      .getByRole('button', { name: 'Filter', exact: true })
      .click();
    expect(await edged(page.getByRole('dialog', { name: 'Filter' }))).toBe(true);

    await openKit(page, 'panels', { forcedColors: true, width: 1440, height: 900 });
    await specimen(page, 'Beside a list of sample requests')
      .getByRole('button', { name: 'Open ACC-PR-7KQ2MZ' })
      .click();
    expect(await edged(page.getByRole('dialog', { name: 'ACC-PR-7KQ2MZ' }))).toBe(true);
  });
});

/**
 * The fix round of task R5.2 in a browser: what jsdom cannot show of it (a press that lands on something else, a control under a sticky header, a scroll the browser clamps, a
 * top layer, a box that is narrow). Each test names the break it catches and failed before the fix it holds.
 */
test.describe('the fix round of task R5.2 in a browser', () => {
  const NO_RECORD = 'No record is open.';

  // Break caught: the stretched button that opens a row lying over a field in a cell, so that a press on the field opened the record and never reached the field (M4).
  test('gives a press on a field in a cell to the field, and opens nothing', async ({ page }) => {
    await openKit(page, 'data', { width: 1440, height: 900 });
    const fields = specimen(page, 'A field in a cell');
    const note = fields.getByRole('textbox', { name: /^Note for / }).first();
    const hub = fields.getByRole('combobox', { name: /^Hub for / }).first();

    for (const field of [note, hub]) {
      await field.scrollIntoViewIfNeeded();
      const at = await box(field);
      await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      await expect(field).toBeFocused();
    }
    await expect(fields.getByText(NO_RECORD)).toBeVisible();
  });

  // Break caught: only the 20px box of the checkbox being the target, so that a press beside it (in the cell, which is 44px wide) opened the record (M4): the whole cell is the
  // box's, at least 24px in each direction (WCAG 2.5.8), and a press in it chooses the row and opens nothing.
  test('chooses the row on a press beside the box, and opens nothing', async ({ page }) => {
    // Motion is reduced, so that the bar of acts is where it will rest the moment it is there.
    await openKit(page, 'data', { width: 1440, height: 900, reducedMotion: true });
    const two = specimen(page, 'Two lines (a code over a name)');
    const checkbox = two.getByRole('checkbox', { name: 'Select ACC-PR-4HT9WD' });
    const target = checkbox.locator('xpath=ancestor::label[contains(@class,"ui-data-table__box")]');
    await checkbox.scrollIntoViewIfNeeded();

    const area = await box(target);
    expect(area.width).toBeGreaterThanOrEqual(24);
    expect(area.height).toBeGreaterThanOrEqual(24);
    // The box is read again before each press: choosing a row brings the bar of acts in above the rows, which moves them down.
    const pressBeside = async (side: 'left' | 'right') => {
      const at = await box(checkbox);
      await page.mouse.click(
        side === 'left' ? at.x - 8 : at.x + at.width + 8,
        at.y + at.height / 2,
      );
    };
    for (const side of ['left', 'right'] as const) {
      await pressBeside(side);
      await expect(checkbox, `a press to the ${side} chooses`).toBeChecked();
      await expect(two.getByRole('group', { name: 'Actions for the chosen rows' })).toBeVisible();
      await pressBeside(side);
      await expect(checkbox, `a second press to the ${side} clears`).not.toBeChecked();
    }
    await expect(two.getByText(NO_RECORD)).toBeVisible();
  });

  // Break caught: a control that takes focus under the sticky header of a box that has scrolled (the arrows move to a row that the header covers), which hides the focus
  // from a person who cannot see where it went (WCAG 2.4.11) (M6).
  test('keeps the control that takes focus clear of the header while the rows are scrolled', async ({
    page,
  }) => {
    await openKit(page, 'data', { width: 1440, height: 900 });
    const boxed = specimen(page, 'A box of its own');
    const scroller = boxed.locator('.ui-data-table__scroller');
    // The sticky cell, not the `thead` (a `thead` is not sticky: its cells are, and its own box scrolls away with the rows, so it is no reference).
    const header = boxed.locator('thead th').first();
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const last = boxed.getByRole('button', { name: /^Open / }).last();
    await last.focus();

    for (let step = 0; step < 8; step += 1) {
      await page.keyboard.press('ArrowUp');
      const focused = page.locator(':focus');
      const under = (await box(header)).y + (await box(header)).height;
      expect((await box(focused)).y, `step ${String(step + 1)}`).toBeGreaterThanOrEqual(under - 1);
    }
  });

  // Break caught: the place the person left put back while the table was still loading short rows, where the browser clamps the scroll to the top and nothing applies it again
  // when the rows arrive (M7).
  test('puts the place the person left back once the rows have arrived', async ({ page }) => {
    await openKit(page, 'data', { width: 1440, height: 900 });
    const scroller = specimen(page, 'Loading, then the rows').locator('.ui-data-table__scroller');

    await expect
      .poll(() => scroller.evaluate((element) => Math.round(element.scrollTop)))
      .toBe(200);
  });

  // Break caught: a menu, a popover, a filter or a tooltip drawn into the page behind the dialog that opened it, under its top layer and inert, so that it cannot be seen or
  // used (M8).
  test('draws the menu, the popover, the filter and the tooltip into the dialog and reaches each', async ({
    page,
  }) => {
    await openKit(page, 'overlays', { width: 1440, height: 900, reducedMotion: true });
    await page.getByRole('button', { name: 'Open the request' }).click();
    const dialog = page.getByRole('dialog', { name: 'Request ACC-PR-7KQ2MZ' });
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: 'More actions for ACC-PR-7KQ2MZ' }).click();
    const menu = page.locator('dialog [data-slot="dropdown-menu-content"]');
    await expect(menu).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Add a note' }).click();
    await expect(menu).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Who can read this' }).hover();
    await expect(page.locator('dialog [data-slot="tooltip-content"]').first()).toBeVisible();

    await dialog.getByRole('button', { name: 'Choose a hub' }).click();
    const popover = page.locator('dialog [data-slot="popover-content"]');
    await expect(popover).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: 'Filter the notes', exact: true }).click();
    await expect(dialog.getByRole('dialog', { name: 'Filter the notes' })).toBeVisible();
  });

  // Break caught: a toast raised as a dialog closes, drawn behind the dialog's scrim and inert, where nobody sees or reaches it (M11): it is held, and shown after the dialog is gone.
  test('shows a toast raised in a dialog after the dialog has closed, and not before', async ({
    page,
  }) => {
    await openKit(page, 'overlays', { width: 1440, height: 900, reducedMotion: true });
    await page.evaluate(() => {
      const order: string[] = [];
      (window as unknown as { order: string[] }).order = order;
      document.addEventListener(
        'close',
        () => {
          order.push('dialog closed');
        },
        true,
      );
      new MutationObserver(() => {
        if (document.querySelector('.ui-toast') !== null && !order.includes('toast shown'))
          order.push('toast shown');
      }).observe(document.body, { childList: true, subtree: true });
    });

    await page.getByRole('button', { name: 'Add a note', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Add a note' })).toBeVisible();
    await page.getByRole('button', { name: 'Save the note' }).click();

    await expect(page.locator('.ui-toast', { hasText: 'The note is saved.' })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { order: string[] }).order)).toEqual([
      'dialog closed',
      'toast shown',
    ]);
  });

  // Break caught: a toast over the submit bar that sticks to the bottom of a phone (it covers the one control the person needs), where the bar publishes its height and the
  // toast stands above it (M11).
  test('stands a toast above a bar at the bottom of a phone', async ({ page }) => {
    await openKit(page, 'menus', { width: 390, height: 800, reducedMotion: true });
    await page.getByRole('button', { name: 'Show a submit bar' }).click();
    const bar = page.getByTestId('sticky-bar');
    await expect(bar).toBeVisible();
    await page.getByRole('button', { name: 'Success', exact: true }).click();
    const toast = page.locator('.ui-toast', { hasText: 'Request ACC-PR-7KQ2MZ confirmed.' });
    await expect(toast).toBeVisible();

    const above = await box(toast);
    expect(above.y + above.height).toBeLessThanOrEqual((await box(bar)).y + 0.5);
  });

  // Break caught: a table that scrolls sideways on a phone in place of cards, or cards where there is room for the table (M12): which is drawn follows the table's own box.
  test('draws cards where its box is narrow and the table where it is wide, each card one press', async ({
    page,
  }) => {
    await openKit(page, 'data', { width: 1440, height: 900 });
    const narrow = specimen(page, 'Cards, where the box is narrow');
    await expect(narrow.locator('.ui-data-table__cards')).toBeVisible();
    await expect(narrow.getByRole('table')).toHaveCount(0);
    // The second card is confirmed already, so it has no act at its end: a press at its far edge, where no control is, opens the record (the one button is stretched over the card).
    const card = narrow.locator('.ui-data-table__card').nth(1);
    await card.scrollIntoViewIfNeeded();
    const at = await box(card);
    await page.mouse.click(at.x + at.width - 8, at.y + at.height / 2);
    await expect(narrow.getByText(/^Opened ACC-PR-4HT9WD/)).toBeVisible();
    expect(
      await narrow
        .locator('.ui-data-table__scroller')
        .evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(0);

    const wide = specimen(page, 'Single line, 36px rows');
    await expect(wide.getByRole('table')).toBeVisible();
    await expect(wide.locator('.ui-data-table__cards')).toHaveCount(0);
  });

  // Break caught (the Product Owner, 10 November 2026: no table scrolls sideways): the lesser columns kept at a width that has no room for them, so that a side panel opened beside the table
  // makes it scroll sideways (M12), or taken away at a width that holds them (the old thresholds of 64rem and 48rem, which a table of narrow columns did not need). The columns go as far as it
  // takes, the most lesser first, the row's name and its state always staying.
  test('lets the lesser columns go as far as it takes for the box not to scroll, and the others stay', async ({
    page,
  }) => {
    await openKit(page, 'data', { width: 1440, height: 900 });
    const sideways = (box: Locator) =>
      box
        .locator('.ui-data-table__scroller')
        .evaluate((element) => element.scrollWidth - element.clientWidth);

    const wide = specimen(page, 'Column fit at 70rem');
    await expect(wide.getByRole('columnheader')).toHaveCount(6);
    expect(await sideways(wide)).toBeLessThanOrEqual(0);

    const narrow = specimen(page, 'Column fit at 41rem');
    await expect(narrow.getByRole('columnheader', { name: 'Request' })).toBeVisible();
    await expect(narrow.getByRole('columnheader', { name: 'State' })).toBeVisible();
    // The most lesser went first: the two columns of weight 3 are gone before any of weight 2.
    await expect(narrow.getByRole('columnheader', { name: 'Hub' })).toHaveCount(0);
    await expect(narrow.getByRole('columnheader', { name: 'Packages' })).toHaveCount(0);
    expect(await narrow.getByRole('columnheader').count()).toBeLessThan(6);
    // And no more than it took: the least lesser column stays while the box still holds it (they go one at a time, not all at once).
    await expect(narrow.getByRole('columnheader', { name: 'Service date' })).toBeVisible();
    expect(await sideways(narrow)).toBeLessThanOrEqual(0);
  });

  // Break caught (the Product Owner, 11 November 2026): text cells that shrink to a letter ("One-packag / e / excepti / on"): `overflow-wrap: anywhere` on the page lowers every cell's least width to one
  // character, so the fit never dropped a lesser column for text. A prose column keeps 8rem and its words break at their spaces only; the lesser columns go first, and the rows are no taller than that.
  test('keeps the words of a prose column whole, and takes the lesser columns away to make their room', async ({
    page,
  }) => {
    await openKit(page, 'data', { width: 1440, height: 900 });
    const prose = specimen(page, 'Prose columns at 44rem');
    await prose.scrollIntoViewIfNeeded();
    await expect(prose.getByRole('columnheader', { name: 'Needs' })).toBeVisible();

    // The lesser columns went (the packages first), and what is drawn is not crushed: no word is broken inside and no row is taller than its prose needs at 8rem.
    await expect(prose.getByRole('columnheader', { name: 'Packages' })).toHaveCount(0);
    const words = await wordsOf(prose.getByRole('table'));
    expect(words.broken).toEqual([]);
    expect(words.tall).toEqual([]);
    expect(
      await prose
        .locator('.ui-data-table__scroller')
        .evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(0);
    // The least room of a prose cell is its block, 8rem wide at the least.
    const widths = await prose
      .locator('tbody .ui-data-table__cell')
      .evaluateAll((blocks) => blocks.map((block) => block.getBoundingClientRect().width));
    expect(widths.length).toBeGreaterThan(0);
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(127);
  });

  // Break caught (the Product Owner, 11 November 2026): the page's `overflow-wrap: anywhere` left on the table, which lowers a plain column's least width to a letter, so that the fit sees room that is
  // not there and keeps the lesser column while the words are crushed. The longest word of a column holds the column: the lesser column goes, and no word is broken.
  test('lets the longest word of a plain column hold its column, and takes the lesser column away', async ({
    page,
  }) => {
    await openKit(page, 'data', { width: 1440, height: 900 });
    const plain = specimen(page, 'Plain words at 30rem');
    await plain.scrollIntoViewIfNeeded();
    await expect(plain.getByRole('columnheader', { name: 'Sender' })).toBeVisible();
    await expect(plain.getByRole('columnheader', { name: 'Packages' })).toHaveCount(0);
    expect((await wordsOf(plain.getByRole('table'))).broken).toEqual([]);
    expect(
      await plain
        .locator('.ui-data-table__scroller')
        .evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(0);
  });

  // Break caught (run 7, Stage 1.2): a list whose rows open nothing that takes a column away, so that a fact is on no screen. Where its columns cannot fit it is cards, with every fact; where they
  // fit it is the table, with every column.
  test('draws a list that opens nothing as cards where its columns cannot fit, and as a table where they can', async ({
    page,
  }) => {
    await openKit(page, 'data', { width: 1440, height: 900 });
    const tight = specimen(page, 'A list that opens nothing at 45rem');
    await tight.scrollIntoViewIfNeeded();
    await expect(tight.getByRole('list')).toBeVisible();
    await expect(tight.getByRole('table')).toHaveCount(0);
    const first = tight.getByRole('listitem').first();
    for (const fact of ['When', 'Sender', 'To', 'Number', 'Booked by a vendor from the shop']) {
      await expect(first).toContainText(fact);
    }
    expect(
      await tight
        .locator('.ui-data-table__scroller')
        .evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(0);

    const roomy = specimen(page, 'A list that opens nothing at 75rem');
    await roomy.scrollIntoViewIfNeeded();
    await expect(roomy.getByRole('table')).toBeVisible();
    await expect(roomy.getByRole('columnheader')).toHaveCount(5);
    await expect(roomy.getByRole('list')).toHaveCount(0);
  });

  // Break caught (run 7, Stage 1.3): the fit measured once, in the face the browser shows first (`font-display: swap`), so that when Inter arrives the columns chosen for the fallback face are the
  // wrong ones. The fallback here is wider than Inter (a monospace face) and the face is held back: the table draws fewer columns than Inter needs room for, and when the faces finish loading it
  // measures again and brings the columns back, with no change of the window.
  test('measures the fit again when the faces finish loading', async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/\.woff2(\?.*)?$/, async (route) => {
      await held;
      await route.continue();
    });
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        // The property of the root's own style, set through the CSS object model: a <style> element would be refused by the strict policy of a production build.
        document.documentElement.style.setProperty(
          '--font-family-sans',
          'Inter, "Courier New", monospace',
        );
      });
    });
    const seen = watchPage(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${KIT}/data`, { waitUntil: 'domcontentloaded' });
    // The same table in four boxes, a little narrower or wider than each other: the engines set Inter and the fallback at different widths, so the box at which the two faces call for a different
    // number of columns is not the same in each, and some box of the four is.
    const widths = ['38rem', '41rem', '44rem', '47rem'];
    const boxes = widths.map((width) => specimen(page, `Prose columns at ${width}`));
    for (const box of boxes)
      await expect(box.getByRole('columnheader', { name: 'Needs' })).toBeVisible();
    // Every time a heading cell is put in the four tables from here on: a fit that measures again puts every column back before it takes the ones that do not fit away again.
    await page.evaluate(() => {
      const seen = { restarts: 0 };
      (window as unknown as { __faces: typeof seen }).__faces = seen;
      for (const head of document.querySelectorAll('figure thead')) {
        new MutationObserver((records) => {
          for (const record of records) {
            if ([...record.addedNodes].some((node) => node.nodeName === 'TH')) seen.restarts += 1;
          }
        }).observe(head, { childList: true, subtree: true });
      }
    });

    release();
    await page.evaluate(() => document.fonts.ready);
    // The faces are in, and the tables measured again by themselves: with no change of the window, headings were put back (the engines set Inter and the fallback at different widths, so a count of
    // columns that grows is not the same in each; the measure begun again is), and no box scrolls sideways.
    await expect
      .poll(
        () =>
          page.evaluate(
            () => (window as unknown as { __faces: { restarts: number } }).__faces.restarts,
          ),
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
    for (const box of boxes) {
      expect(
        await box
          .locator('.ui-data-table__scroller')
          .evaluate((element) => element.scrollWidth - element.clientWidth),
      ).toBeLessThanOrEqual(0);
    }
    expect(seen.problems).toEqual([]);
  });

  // Break caught (the Product Owner's review of ba9a18c; WebKit on Linux reported "ResizeObserver loop completed with undelivered notifications" in the test above): a table that changes its rows,
  // its columns or its cards inside the callback of a ResizeObserver, which draws a layout the observers are then told of again in the very frame that is delivering them. Every callback of every
  // observer the page makes is wrapped, and the nodes put in or taken out of a table while it runs are listed: as the box narrows to cards and widens to the table again, none is, in any engine.
  test('puts nothing in a table or takes nothing out of it inside the callback of a ResizeObserver', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const inside: string[] = [];
      (window as unknown as { __inside: string[] }).__inside = inside;
      const watcher = new MutationObserver(() => undefined);
      watcher.observe(document, { childList: true, subtree: true });
      const Native = window.ResizeObserver;
      window.ResizeObserver = class extends Native {
        constructor(callback: ResizeObserverCallback) {
          super((entries, observer) => {
            // What happened before the callback is not its doing: what is taken after it is.
            watcher.takeRecords();
            callback(entries, observer);
            for (const record of watcher.takeRecords()) {
              if (!(record.target instanceof Element)) continue;
              if (record.target.closest('.ui-data-table') === null) continue;
              inside.push(
                `${record.target.className}: ${String(record.addedNodes.length)} in, ${String(record.removedNodes.length)} out`,
              );
            }
          });
        }
      };
    });
    await openKit(page, 'example-queue', { width: 1280, height: 900 });
    await expect(page.locator('.ui-data-table__table').first()).toBeVisible();

    await page.setViewportSize({ width: 320, height: 800 });
    await expect(page.locator('.ui-data-table__cards').first()).toBeVisible();
    await expect(page.locator('.ui-data-table__table')).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.locator('.ui-data-table__table').first()).toBeVisible();
    await expect(page.locator('.ui-data-table__cards')).toHaveCount(0);

    expect(
      await page.evaluate(() => (window as unknown as { __inside: string[] }).__inside),
    ).toEqual([]);
  });

  // Break caught (run 7, Stage 1.3): a table that watches its box and not itself, so that what is in it growing wider (a cell that gets its words later, a face wider than the first) is never seen: the
  // box scrolls sideways until the window is resized. No resize is made here: a cell grows by itself and the table takes the lesser column away.
  test('takes a lesser column away when what is in the table grows, with no change of the window', async ({
    page,
  }) => {
    await openKit(page, 'data', { width: 1440, height: 900 });
    const wide = specimen(page, 'Column fit at 70rem');
    await wide.scrollIntoViewIfNeeded();
    await expect(wide.getByRole('columnheader')).toHaveCount(6);
    const sideways = () =>
      wide
        .locator('.ui-data-table__scroller')
        .evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(await sideways()).toBeLessThanOrEqual(0);

    // The cell of the last column, which is the most lesser, gets a long unbroken line of its own.
    await wide
      .locator('tbody tr')
      .first()
      .locator('td')
      .last()
      .evaluate((cell) => {
        const grown = document.createElement('div');
        grown.style.width = '60rem';
        grown.style.height = '1px';
        cell.append(grown);
      });

    await expect.poll(sideways).toBeLessThanOrEqual(0);
    await expect(wide.getByRole('columnheader', { name: 'Hub' })).toHaveCount(0);
    await expect(wide.getByRole('columnheader', { name: 'Request' })).toBeVisible();
  });

  // Break caught (run 7, Stage 1.7; the run 6 reading leaned on React's own timing; the Product Owner's review of ba9a18c, which moved the change a live resize brings to the next animation frame
  // so that no observer's callback changes the layout, and so accepts one frame of the earlier layout there): the first measure of a table left to an observer, a timer or a frame, so that the
  // first frame it shows in a narrow box is the table and the cards come a render later. The first measure is a layout effect, which React finishes before the first paint: every frame that
  // shows the list in a box of 320px shows cards, sampled before each frame is painted from the first frame of the page.
  test('draws the cards in every frame it shows in a narrow box, and never the table for a frame', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const drawn: { table: boolean; cards: boolean }[] = [];
      (window as unknown as { __drawn: typeof drawn }).__drawn = drawn;
      const sample = (): void => {
        const table = document.querySelector('.ui-data-table__table') !== null;
        const cards = document.querySelector('.ui-data-table__cards') !== null;
        if (table || cards) drawn.push({ table, cards });
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await openKit(page, 'example-queue', { width: 320, height: 800 });
    await expect(page.locator('.ui-data-table__cards').first()).toBeVisible();
    await expect(page.locator('.ui-data-table__table')).toHaveCount(0);
    // Two frames more, so that a table that came later than the cards would be sampled.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              resolve();
            });
          });
        }),
    );

    const drawn = await page.evaluate(
      () => (window as unknown as { __drawn: { table: boolean; cards: boolean }[] }).__drawn,
    );
    expect(drawn.filter((frame) => frame.cards).length).toBeGreaterThan(0);
    expect(drawn.filter((frame) => frame.table)).toEqual([]);
  });

  // Break caught (run 7, Stage 1.4; the Product Owner suspected that the fit oscillates with the page's scrollbar on his Windows, whose scrollbars take room: a column dropped shortens the rows, the page
  // no longer needs its scrollbar, the box widens by its width, every column comes back, the page grows past the window again, and so on). Not reproduced: the fit restarts, in the frame after the
  // observer was told, and measures in one synchronous flush (a layout effect inside `flushSync`), and the layout it reads already has the scrollbar the restarted rows bring, so it drops the column again
  // before anything is drawn and the widening it settles on starts nothing. The page here is about as tall as the window with the lesser column and shorter without it, and the box holds the table
  // with the scrollbar away and not with it: the header is changed in the first moments (two restarts, each in one flush) and then not at all, in the next ninety frames. A fit that restarted outside
  // that flush (an update left to the next render), or one that started itself again each frame, is the break this holds.
  test('settles when the page is about as tall as the window, and then leaves its columns alone', async ({
    page: provided,
    baseURL,
    browserName,
  }) => {
    // Chromium is started as the Product Owner's Windows runs it, with the scrollbars drawn; the other engines are run as they are, and the test is skipped where their scrollbar takes no room.
    await withScrollbars(provided, browserName, baseURL, async (page) => {
      const url = (ballast: number) => `${KIT}/data?ballast=${String(ballast)}`;
      const list = () => specimen(page, 'A list near the height of the window');
      // The page is taller than the window to begin with, so it has its scrollbar: its width, the box's room beside it, what the table needs and the height of the page (the ballast changes none of them).
      await page.setViewportSize({ width: 1100, height: 1200 });
      await page.goto(url(0));
      await expect(list().getByRole('columnheader', { name: 'Notes' })).toBeVisible();
      const measured = await list()
        .locator('.ui-data-table__scroller')
        .evaluate((box) => {
          const table = box.querySelector('table');
          if (table === null) throw new Error('no table');
          // The table's own least width (36rem) is taken away while it is measured: what is measured is what its columns need.
          table.style.width = 'min-content';
          table.style.minWidth = '0';
          const needs = table.getBoundingClientRect().width;
          table.style.width = '';
          table.style.minWidth = '';
          return {
            room: box.clientWidth,
            needs,
            scrollbar: window.innerWidth - document.documentElement.clientWidth,
            height: document.documentElement.scrollHeight,
          };
        });
      test.skip(
        measured.scrollbar === 0,
        'this browser draws its scrollbar over the page, and takes no room for it',
      );
      // A table that fits the room by six pixels with no scrollbar, and cannot with one (fifteen pixels or more); 128 is the least room of the column, which the ballast replaces.
      const ballast = Math.floor(measured.room + measured.scrollbar - 6 - measured.needs + 128);
      expect(ballast).toBeGreaterThan(128);

      // A window taller than the page: no scrollbar, and the table fits.
      await page.setViewportSize({ width: 1100, height: measured.height + 400 });
      await page.goto(url(ballast));
      await expect(list().getByRole('columnheader', { name: 'Notes' })).toBeVisible();
      expect(
        await page.evaluate(() => window.innerWidth - document.documentElement.clientWidth),
      ).toBe(0);
      const fits = await list()
        .locator('.ui-data-table__scroller')
        .evaluate((box) => box.scrollWidth <= box.clientWidth + 1);
      expect(fits).toBe(true);
      await list()
        .locator('thead')
        .evaluate((head) => {
          const seen: number[] = [];
          const drawn = { frames: 0 };
          const watch = window as unknown as { __fit: number[]; __drawn: { frames: number } };
          watch.__fit = seen;
          watch.__drawn = drawn;
          const count = (): void => {
            drawn.frames += 1;
            requestAnimationFrame(count);
          };
          requestAnimationFrame(count);
          // Every time a heading cell is put in or taken out, and in which frame (a column that went and came back in one flush is still seen).
          new MutationObserver((records) => {
            for (const record of records) {
              const cells = [...record.addedNodes, ...record.removedNodes];
              if (cells.some((node) => node.nodeName === 'TH')) seen.push(drawn.frames);
            }
          }).observe(head, { childList: true, subtree: true });
        });

      // The window becomes a little shorter than the page: the page needs its scrollbar, and the box is narrower by its width.
      await page.setViewportSize({ width: 1100, height: measured.height - 80 });

      // The fit was started by the window: it changed the header (at least the column that went) ... and, after the first moments (the restart the window starts and the one the widening starts after
      // it, a frame each), left it alone: ninety frames in a row, a second and a half at 60 a second, without a heading cell put in or taken out. It is frames that are counted and not milliseconds: a
      // frame after a resize takes a few hundred milliseconds where a window this size is drawn in software (the Product Owner's Windows), and the same few frames settle the fit there as anywhere. A
      // fit that never settles never has such a run, and fails with the length of its last one. The budget is the machine's, for a page that is being changed every frame draws slowly.
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const watch = window as unknown as { __fit: number[]; __drawn: { frames: number } };
              const last = watch.__fit.at(-1);
              return last === undefined ? 0 : watch.__drawn.frames - last;
            }),
          {
            message:
              'the window changed the header, and then it went ninety frames in a row untouched (the frames since its last change)',
            timeout: 20_000,
          },
        )
        .toBeGreaterThanOrEqual(90);
      // It settled with the column away and the box not scrolling sideways.
      await expect(list().getByRole('columnheader', { name: 'Notes' })).toHaveCount(0);
      expect(
        await list()
          .locator('.ui-data-table__scroller')
          .evaluate((box) => box.scrollWidth - box.clientWidth),
      ).toBeLessThanOrEqual(0);
    });
  });

  // Break caught (the hosted WebKit runs of 12 and 13 November 2026): a helper that waits for the animations of an element to finish waits for ever when the page's animation clock has stopped, which a
  // hosted WebKit does for seconds (two tooltip tests waited on an animation until the page was closed). It ends them, so that what a test reads next is where they were going, whatever the clock does.
  // An animation of a minute stands for a clock that has stopped: no clock would finish it inside the test.
  test('the wait for the animations of an element ends them at once, so that a clock that has stopped cannot hold a test', async ({
    page,
  }) => {
    await openKit(page, 'overlays', { reducedMotion: true });
    const heading = page.getByRole('heading', { level: 1, name: 'Kit showcase' });
    await heading.evaluate((element) => {
      element.animate([{ opacity: 1 }, { opacity: 0.5 }], { duration: 60_000 });
    });
    expect(await heading.evaluate((element) => element.getAnimations().length)).toBe(1);

    const began = Date.now();
    await animationsDone(heading);

    expect(Date.now() - began).toBeLessThan(5_000);
    expect(await heading.evaluate((element) => element.getAnimations().length)).toBe(0);
    expect(await heading.evaluate((element) => getComputedStyle(element).opacity)).toBe('1');
  });

  // Break caught (the Product Owner's review of ba9a18c, item 5): a words check that finds a card too tall only when it has room that nothing fills, so that a card whose body is squeezed narrower than
  // the room it has (a column it cannot use) wraps its words onto lines that the card then holds, and passes. The body is laid out again, in a copy, at the room it could have (from its own left edge,
  // so a card with a box beside it is counted right, to the card's inner edge), and a card whose body is more than a line taller than that fails. Squeezing one card's body is what proves the check.
  test('the words check fails a card whose body is squeezed narrower than the room it has, and no other', async ({
    page,
  }) => {
    await openKit(page, 'data', { width: 1440, height: 900 });
    const cards = specimen(page, 'Cards, where the box is narrow');
    await cards.scrollIntoViewIfNeeded();
    const region = cards.locator('.ui-data-table__scroller');
    await expect(region.locator('.ui-data-table__card').first()).toBeVisible();
    expect((await wordsOf(region)).tall).toEqual([]);

    await region
      .locator('.ui-data-table__card-body')
      .first()
      .evaluate((body) => {
        body.style.maxWidth = '5rem';
      });

    const squeezed = (await wordsOf(region)).tall;
    expect(squeezed).toHaveLength(1);
    expect(squeezed[0]).toContain('at the room it has');
  });

  // Break caught (the Product Owner, 10 November 2026): a status that breaks at its words ("Waiting for / confirmation") in a table cell or in a card, which makes the row taller and the badge harder
  // to read at a glance. In a table the column takes the badge's width (the table drops its lesser columns to make the room); in a card the badge keeps its width and takes a line of its own.
  test('never wraps a status in a table cell or in a card', async ({ page }) => {
    const linesOf = (badges: Locator) =>
      badges.evaluateAll((all) =>
        all.map((badge) => {
          const style = getComputedStyle(badge);
          const chrome =
            parseFloat(style.paddingTop) +
            parseFloat(style.paddingBottom) +
            parseFloat(style.borderTopWidth) +
            parseFloat(style.borderBottomWidth);
          return Math.round(
            (badge.getBoundingClientRect().height - chrome) / parseFloat(style.lineHeight),
          );
        }),
      );

    await openKit(page, 'data', { width: 1440, height: 900 });
    const table = await linesOf(
      specimen(page, 'Column fit at 41rem').locator('tbody .ui-status-badge'),
    );
    expect(table.length).toBeGreaterThan(0);
    expect(table.every((lines) => lines === 1)).toBe(true);

    const cards = await linesOf(
      specimen(page, 'Cards, where the box is narrow').locator(
        '.ui-data-table__card .ui-status-badge',
      ),
    );
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every((lines) => lines === 1)).toBe(true);
  });

  // Break caught: the filter popover opened on a phone with no margin from the edge of the screen, its text against the glass (M12).
  test('keeps the filter popover clear of the edges of a 390px screen', async ({ page }) => {
    await openKit(page, 'header', { width: 390, height: 800, reducedMotion: true });
    const filter = specimen(page, 'Three filters, with Clear all').getByRole('button', {
      name: 'Filter',
      exact: true,
    });
    await filter.scrollIntoViewIfNeeded();
    await filter.click();
    const popover = await box(page.getByRole('dialog', { name: 'Filter' }));

    expect(popover.x).toBeGreaterThanOrEqual(7.5);
    expect(popover.x + popover.width).toBeLessThanOrEqual(382.5);
  });
});

test.describe('the helper that says a control is whole in the window (run 7, Stage 4.2)', () => {
  // Break caught: a helper that asks only about the window. A control inside a box that scrolls (a table's own box, a panel's body) can lie inside the window and be cut off by the edge of that box,
  // and the share of the control in view, which `toBeInViewport({ ratio: 1 })` asked, saw it and a box check of the window does not. Here a button half behind the edge of the box that holds it is
  // inside the window on all four sides: the helper must refuse it, and accept the same button once it is wholly inside the box.
  test('refuses a control that the box which holds it cuts off, and accepts it once it is whole', async ({
    page,
  }) => {
    await openKit(page, 'data', { width: 1280, height: 900 });
    await page.evaluate(() => {
      const box = document.createElement('div');
      box.id = 'whole-box';
      box.style.cssText =
        'position:fixed;left:40px;top:40px;width:200px;height:80px;overflow:auto;background:#fff;z-index:99999';
      const control = document.createElement('button');
      control.id = 'whole-control';
      control.type = 'button';
      control.textContent = 'Create the run';
      control.style.cssText = 'display:block;margin-left:150px;width:120px;height:30px';
      box.append(control);
      document.body.append(box);
    });
    const control = page.locator('#whole-control');
    const inside = await box(control);
    expect(inside.x + inside.width).toBeLessThanOrEqual(1280);

    await expect(expectWholeInTheWindow(page, control)).rejects.toThrow(/cuts the control off/);

    await page.locator('#whole-control').evaluate((element) => {
      element.style.marginLeft = '10px';
      element.style.width = '120px';
    });
    await expectWholeInTheWindow(page, control);
  });
});

/** A photo that the browser can really decode and draw: one opaque pixel. */
const TINY_PNG = onePixelPng();

/**
 * The photo kit of the receiving screens (Run D, S1.35c-0): the grid, the viewer, the photo mode of the evidence upload and its gate, the connection banner and the sizes of the hub floor, in the pages that
 * only a browser can lay out. The behaviour is held in jsdom (`PhotoGrid.test.tsx` and the others); this is what the stylesheet draws and what the browser does that jsdom cannot.
 */
test.describe('the photo kit in a browser', () => {
  const GRID = 'Normal, ticked, missing, set apart, with a badge';

  // Break caught: a grid that is two to a row on a 390px phone, a tile under the 56px floor or out of shape, a grid that does not fill the room it has on a desk, or one that scrolls sideways.
  for (const width of [390, 1280]) {
    test(`lays the tiles in square rows, as many as the room holds and none under 56px, at ${String(width)}px`, async ({
      page,
    }) => {
      await openKit(page, 'photos', { width, height: 900 });
      const frame = specimen(page, GRID);
      const boxes = await Promise.all((await frame.getByRole('button').all()).map(box));
      const list = await box(frame.getByRole('list', { name: 'Sample photos of one stop' }));

      expect(boxes).toHaveLength(7);
      const top = boxes[0]?.y ?? 0;
      const firstRow = boxes.filter((each) => Math.abs(each.y - top) < 2).length;
      // As many tiles to a row as the grid has columns (the browser's own count of them, which is the stylesheet's `auto-fill` of the room there is), and the width is in every message so that a run that fails says what
      // it measured: the CI run of 16 November 2026 said "got 2" and not how wide the list was.
      const columns = await frame
        .getByRole('list', { name: 'Sample photos of one stop' })
        .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
      // What the stylesheet says, from the room measured: a column is 6rem (96px) at least and the gap is 12px, so a room holds as many columns as `floor((room + 12) / (96 + 12))`. The count is never written
      // down as a number of the phone: the room is measured, and the specimen is given the room a receiving screen gives a grid (`edge`), where a 390px phone has 324px and so three columns.
      const held = Math.floor((list.width + 12) / (96 + 12));
      const measured = `the list is ${String(list.width)}px wide: ${String(held)} columns of 96px and a gap of 12px, the browser has ${String(columns)}`;
      expect(columns, measured).toBe(held);
      expect(firstRow, measured).toBe(Math.min(7, held));
      if (width === 390) expect(list.width, measured).toBeGreaterThanOrEqual(3 * 96 + 2 * 12);
      for (const each of boxes) {
        expect(each.width).toBeGreaterThanOrEqual(56);
        expect(each.height).toBeGreaterThanOrEqual(56);
        expect(Math.abs(each.width - each.height)).toBeLessThan(1.5);
      }
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    });
  }

  // Break caught: a grid that is seven stops of the Tab key (a person tabs through sixty photos), or arrow keys that move the wrong way or by the wrong step.
  test('is one stop of the Tab key, and the arrow keys move by one tile and by a row', async ({
    page,
  }) => {
    await openKit(page, 'photos', { width: 390, height: 900 });
    const frame = specimen(page, GRID);
    const tile = (n: number): Locator =>
      frame.getByRole('button', { name: new RegExp(`^Sample parcel ${String(n)}(,|$)`) });

    // A row down is as many tiles on as the grid has columns (what the room holds: 6rem and a gap of 12px, measured, as in the spec above), so from the second tile it is tile 2 plus the columns, the fifth at 390px.
    const room = await box(frame.getByRole('list', { name: 'Sample photos of one stop' }));
    const columns = Math.floor((room.width + 12) / (96 + 12));
    expect(columns, `the list is ${String(room.width)}px wide`).toBeGreaterThanOrEqual(3);
    await tile(1).focus();
    await page.keyboard.press('ArrowRight');
    await expect(tile(2)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(tile(2 + columns)).toBeFocused();
    await page.keyboard.press('End');
    await expect(tile(7)).toBeFocused();
    await page.keyboard.press('Home');
    await expect(tile(1)).toBeFocused();
    const stops = await frame
      .getByRole('button')
      .evaluateAll(
        (buttons) => buttons.filter((button) => (button as HTMLElement).tabIndex === 0).length,
      );
    expect(stops).toBe(1);
  });

  // Break caught: a viewer that is wider than a phone, buttons under the floor, arrow keys, a swipe or Escape that do nothing, or focus that is not given back to the button that opened it.
  test('opens the viewer, moves by the arrow keys, the buttons and a swipe, and closes on Escape with focus back', async ({
    page,
  }) => {
    await openKit(page, 'photos', { width: 390, height: 844 });
    const opener = page.getByRole('button', { name: 'Open the sample photos' });
    await opener.click();
    // The viewer is named by the photo it shows, which changes as the person moves: it is found by the kind of name, and not by the first photo's.
    const dialog = page.getByRole('dialog', { name: /^Sample photo \d$/ });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleName('Sample photo 1');
    await expect(dialog.getByText('1 of 5')).toBeVisible();

    await page.keyboard.press('ArrowRight');
    await expect(dialog.getByText('2 of 5')).toBeVisible();
    await dialog.getByRole('button', { name: 'Next photo' }).click();
    await expect(dialog.getByText('3 of 5')).toBeVisible();
    await expect(dialog).toHaveAccessibleName('Sample photo 3');

    // A swipe of a finger to the left across the photo: the pointer events of a touch, which the stage hears.
    const target = dialog.locator('.ui-photo-viewer__stage');
    const stage = await box(target);
    const middle = stage.y + stage.height / 2;
    const touch = { pointerType: 'touch', pointerId: 7, isPrimary: true };
    await target.dispatchEvent('pointerdown', {
      ...touch,
      clientX: stage.x + stage.width - 20,
      clientY: middle,
    });
    await target.dispatchEvent('pointerup', { ...touch, clientX: stage.x + 20, clientY: middle });
    await expect(dialog.getByText('4 of 5')).toBeVisible();

    for (const name of ['Previous photo', 'Next photo', 'Close the photo']) {
      expect((await box(dialog.getByRole('button', { name }))).height).toBeGreaterThanOrEqual(56);
    }
    expect((await box(dialog)).width).toBeLessThanOrEqual(390);
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });

  // Break caught: a viewer that animates when a person asked for less motion.
  test('does not animate a change of photo under reduced motion', async ({ page }) => {
    await openKit(page, 'photos', { width: 1280, height: 900, reducedMotion: true });
    await page.getByRole('button', { name: 'Open the sample photos' }).click();
    const dialog = page.getByRole('dialog', { name: /^Sample photo \d$/ });
    await expect(dialog.getByText('1 of 5')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(dialog.getByText('2 of 5')).toBeVisible();

    const name = await dialog
      .locator('.ui-photo-viewer__photo')
      .evaluate((element) => getComputedStyle(element).animationName);
    expect(name).toBe('none');
  });

  // Break caught: a photo mode that takes a document, a camera that is not the one at the back, a preview that is not drawn on a canvas (a picture from an object URL is refused by the policy's own rule), a gate
  // that says nothing of an upload in a part of the form that is shut, or a submit that does not wait for a photo that is on its way.
  test('takes a photo with the camera, shows it back on a canvas, and the form says what it waits for, also for a shut part', async ({
    page,
  }) => {
    const seen = await openKit(page, 'photos', { width: 390, height: 900 });
    const form = specimen(page, 'A form that waits for its photos');
    const cameras = form.locator('input[capture]');
    await expect(cameras).toHaveCount(2);
    await expect(cameras.nth(0)).toHaveAttribute('capture', 'environment');
    await expect(cameras.nth(0)).toHaveAttribute('accept', 'image/*');
    const send = form.getByRole('button', { name: 'Send the count' });
    await expect(send).toBeEnabled();

    // The seal's upload sits in a part of the form that is shut: nothing in it can be seen.
    await cameras
      .nth(0)
      .setInputFiles({ name: 'image.png', mimeType: 'image/png', buffer: TINY_PNG });
    await expect(
      form.getByText(
        'Photos of the seal is still being sent. Wait until it says Stored, then send.',
      ),
    ).toBeVisible();
    await expect(send).toBeDisabled();
    await cameras
      .nth(1)
      .setInputFiles({ name: 'image.png', mimeType: 'image/png', buffer: TINY_PNG });
    await expect(
      form.getByText(
        'Photos of the seal and Photos of the count are still being sent. Wait until they say Stored, then send.',
      ),
    ).toBeVisible();

    // The photo of the count is shown back on a canvas of 5rem, named by its place (the seal's upload has a "Photo 1" of its own, in the part that is shut: the list of the count is the one asked).
    await expect(
      form.getByRole('list', { name: 'Photos of the count: photos added' }).getByText(/^Photo 1/),
    ).toBeVisible();
    const preview = await box(form.locator('canvas:visible'));
    expect(preview.width).toBeCloseTo(80, 0);
    expect(preview.height).toBeCloseTo(80, 0);
    // It is drawn, from the photo's one pixel (a canvas that was not drawn on is transparent).
    await expect
      .poll(() =>
        form
          .locator('canvas:visible')
          .evaluate((canvas) =>
            (canvas as HTMLCanvasElement)
              .getContext('2d')
              ?.getImageData(80, 80, 1, 1)
              .data.join(','),
          ),
      )
      .toBe('200,48,32,255');

    // Both are stored after a moment, and the form is free.
    await expect(send).toBeEnabled({ timeout: 10_000 });
    expect(seen.problems).toEqual([]);
  });

  // Break caught: a banner that does not come when the network goes, one that stays when it is back, or one that is a layer over the page.
  test('says what is not saved while the network is off, and stops when it is back', async ({
    page,
    context,
  }) => {
    await openKit(page, 'photos', { width: 390, height: 900 });
    const words = 'No connection. What you do now is not saved.';
    const frame = specimen(page, 'Online: nothing is drawn');
    await expect(frame.getByText(words)).toBeHidden();

    await context.setOffline(true);
    await expect(frame.getByText(words)).toBeVisible();
    const position = await frame
      .getByText(words)
      .evaluate((element) => getComputedStyle(element.closest('p') ?? element).position);
    expect(position).toBe('static');

    await context.setOffline(false);
    await expect(frame.getByText(words)).toBeHidden();
  });

  // Break caught: the floor sizes that are not 56px on a tablet, or a radio or a checkbox whose target is the small circle or box and not the row.
  test('draws the floor sizes at 56px and the medium button at its own 44px', async ({ page }) => {
    await openKit(page, 'photos', { width: 768, height: 900 });
    const buttons = await specimen(page, 'Button, medium and large').getByRole('button').all();
    const heights = await Promise.all(buttons.map(async (button) => (await box(button)).height));

    expect(heights[0]).toBeCloseTo(44, 0);
    expect(heights[1]).toBeGreaterThanOrEqual(56);
    expect(heights[2]).toBeGreaterThanOrEqual(56);
    const rows = await specimen(page, 'Radio group, large').locator('.ui-radio__label').all();
    expect(rows).toHaveLength(3);
    for (const row of rows) expect((await box(row)).height).toBeGreaterThanOrEqual(56);
    expect(
      (await box(specimen(page, 'Checkbox, large').locator('.ui-checkbox__label'))).height,
    ).toBeGreaterThanOrEqual(56);
  });

  // Break caught (the pictures of the receiving screens, defects 1 and 11): a viewer as tall as its content, so that at 1280 x 800 the place and the three buttons began below the screen and were reached by
  // scrolling inside it, and the viewer went back to the top after every Next; a photo that takes the room the controls need; and controls that move between photos (a description of a different height).
  // The photo is the page's, here as the receiving run draws it: the picture and, under it, a button of the page's own.
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [768, 1024],
    [1280, 800],
    [1024, 600],
  ] as const) {
    test(`keeps every control of the viewer on the screen, and still, at ${String(width)} x ${String(height)}`, async ({
      page,
    }) => {
      await openKit(page, 'photos', { width, height });
      await page.getByRole('button', { name: 'Open the sample photos' }).click();
      const dialog = page.getByRole('dialog', { name: /^Sample photo \d$/ });
      await expect(dialog.getByText('1 of 5')).toBeVisible();
      await atRest(dialog);
      const controls = ['Previous photo', 'Next photo', 'Close the photo'].map((name) =>
        dialog.getByRole('button', { name }),
      );
      // The page's own button under its picture is on the screen too, and keeps its size while the picture gives way.
      const act = dialog.getByRole('button', { name: 'Open the sample parcel' });
      const place = dialog.locator('.ui-photo-viewer__position');

      /** Every control, the page's button and the place are inside the screen, the buttons are the floor's 56px each way, and the viewer does not scroll, down or across. */
      const onTheScreen = async (when: string): Promise<void> => {
        for (const control of [...controls, act, place]) {
          const found = await box(control);
          expect(found.y, `${when}: a control starts above the screen`).toBeGreaterThanOrEqual(0);
          expect(
            found.y + found.height,
            `${when}: a control ends below the screen (${String(height)} px high)`,
          ).toBeLessThanOrEqual(height);
          expect(found.x, `${when}: a control starts left of the screen`).toBeGreaterThanOrEqual(0);
          expect(
            found.x + found.width,
            `${when}: a control ends right of the screen (${String(width)} px wide)`,
          ).toBeLessThanOrEqual(width);
        }
        // The place keeps the room it needs: squeezed between two buttons that are too wide for the row it would be broken over three lines ("1", "of", "5").
        expect(
          (await box(place)).height,
          `${when}: the place is not on one line`,
        ).toBeLessThanOrEqual(30);
        for (const control of [...controls, act]) {
          const found = await box(control);
          expect(found.height, `${when}: a button under the floor`).toBeGreaterThanOrEqual(56);
          expect(found.width, `${when}: a button narrower than the floor`).toBeGreaterThanOrEqual(
            56,
          );
        }
        const scroll = await dialog.evaluate((element) => ({
          top: element.scrollTop,
          beyond: element.scrollHeight - element.clientHeight,
          across: element.scrollWidth - element.clientWidth,
        }));
        expect(
          scroll.beyond,
          `${when}: the viewer has ${String(scroll.beyond)} px to scroll`,
        ).toBeLessThanOrEqual(1);
        expect(
          scroll.across,
          `${when}: the viewer has ${String(scroll.across)} px to scroll across`,
        ).toBeLessThanOrEqual(1);
        expect(scroll.top, `${when}: the viewer is scrolled`).toBe(0);
      };
      await onTheScreen('first photo');

      // The photo has room: the part of the window the controls leave, and a photo that is bigger than that is made to fit it. (The neighbour that is loaded ahead is drawn too, hidden: the one looked at is the
      // photo of the stage.) The picture is the page's own, an image that is as tall as the screen allows: it has to be drawn before it is measured.
      const picture = dialog.locator('.ui-photo-viewer__photo img.photo-picture--full');
      await expect(picture).toHaveJSProperty('complete', true);
      const photo = await box(picture);
      const stage = await box(dialog.locator('.ui-photo-viewer__stage'));
      expect(photo.height, 'the photo has no room').toBeGreaterThanOrEqual(100);
      expect(photo.y).toBeGreaterThanOrEqual(stage.y - 1);
      expect(photo.y + photo.height).toBeLessThanOrEqual(stage.y + stage.height + 1);
      expect(photo.x + photo.width).toBeLessThanOrEqual(stage.x + stage.width + 1);

      // Next: the controls stay where they are (the second photo has no detail line, the first has one) and the viewer does not move.
      const next = controls[1];
      if (next === undefined) throw new Error('no next button');
      const before = await box(next);
      await page.keyboard.press('ArrowRight');
      await expect(dialog.getByText('2 of 5')).toBeVisible();
      await onTheScreen('second photo');
      expect((await box(next)).y, 'the next button moved').toBeCloseTo(before.y, 0);
    });
  }

  // Break caught (defect 11): on a phone "Previous photo" alone on a row, the place under it, and "Next photo" and "Close the photo" sharing the next: Previous, the place and Next are one row, and Close is apart.
  test('puts Previous, the place and Next on one row at 390px, and Close apart', async ({
    page,
  }) => {
    await openKit(page, 'photos', { width: 390, height: 844 });
    await page.getByRole('button', { name: 'Open the sample photos' }).click();
    const dialog = page.getByRole('dialog', { name: /^Sample photo \d$/ });
    await expect(dialog.getByText('1 of 5')).toBeVisible();
    await atRest(dialog);

    const previous = await box(dialog.getByRole('button', { name: 'Previous photo' }));
    const next = await box(dialog.getByRole('button', { name: 'Next photo' }));
    const place = await box(dialog.locator('.ui-photo-viewer__position'));
    const close = await box(dialog.getByRole('button', { name: 'Close the photo' }));
    const middle = (found: { y: number; height: number }): number => found.y + found.height / 2;

    expect(
      Math.abs(middle(previous) - middle(next)),
      'Previous and Next are not on one row',
    ).toBeLessThan(2);
    expect(
      Math.abs(middle(previous) - middle(place)),
      'the place is not on their row',
    ).toBeLessThan(2);
    expect(previous.x + previous.width).toBeLessThanOrEqual(place.x + 1);
    expect(place.x + place.width).toBeLessThanOrEqual(next.x + 1);
    expect(close.y, 'Close is not apart from them').toBeGreaterThanOrEqual(
      previous.y + previous.height - 1,
    );
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  // Break caught (defect 7): the buttons of a photo's row in the photo mode (Retake, Leave out, Try again) at the medium size, 44px, in the dialogs of the hub floor, where every button is 56px.
  test('draws the buttons of a photo’s row in the photo mode at the floor’s 56px', async ({
    page,
  }) => {
    await openKit(page, 'photos', { width: 390, height: 900 });
    const form = specimen(page, 'A form that waits for its photos');
    await form
      .locator('input[capture]')
      .nth(1)
      .setInputFiles({ name: 'image.png', mimeType: 'image/png', buffer: TINY_PNG });
    const row = form.getByRole('list', { name: 'Photos of the count: photos added' });

    for (const name of ['Retake photo 1', 'Leave out photo 1']) {
      expect((await box(row.getByRole('button', { name }))).height, name).toBeGreaterThanOrEqual(
        56,
      );
    }
  });
});

/**
 * The photo viewer looks closely (Run G2, OB-S1-168; the Product Owner's decision D-S7-14 of 24 November 2026): zoom, a look around a zoomed photo and a turn by quarters, on a label as tall as a parcel's (the showcase's
 * `label-sample.png`: 800 x 1200 pixels, drawn, with a red square top-left and a blue bar along the right edge, so that a turn can be told from the pixels). The numbers and the keys are held in jsdom
 * (`PhotoViewer.test.tsx`); this is what the stylesheet draws of them: the photo's own aspect, the fit of a turned photo, the clip of a zoomed one and the motion, in three engines.
 */
test.describe('the photo viewer looks closely, in a browser', () => {
  /** The label's own shape and marks, as fractions of its width and height: the middle of the red square and of the blue bar, upright, and where a turn takes each. */
  const ASPECT = 800 / 1200;
  const RED = { x: 94 / 800, y: 94 / 1200 };
  const BLUE = { x: 758 / 800, y: 500 / 1200 };

  async function openLabel(page: Page, options: OpenOptions = {}) {
    await openKit(page, 'photos', { width: 1280, height: 900, reducedMotion: true, ...options });
    await page.getByRole('button', { name: 'Open the sample label' }).click();
    const dialog = page.getByRole('dialog', { name: /^Sample label \d$/ });
    await expect(dialog.getByText('1 of 2')).toBeVisible();
    const picture = dialog.locator('.ui-photo-viewer__stage img');
    await expect(picture).toHaveJSProperty('complete', true);
    await atRest(dialog);
    return {
      dialog,
      picture,
      room: dialog.locator('.ui-photo-viewer__photo > :first-child'),
      level: dialog.locator('.ui-photo-viewer__view'),
    };
  }

  /** The colour of one pixel of what the page draws in a rectangle, found at a fraction of it: the page is photographed and the photograph is read back in the page (a canvas), so that no decoder is needed here. */
  async function colourAt(
    page: Page,
    clip: { x: number; y: number; width: number; height: number },
    at: { x: number; y: number },
  ): Promise<readonly [number, number, number]> {
    const photograph = await page.screenshot({ clip });
    return page.evaluate(
      async ([encoded, across, down]) => {
        const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext('2d');
        if (context === null) throw new Error('no canvas');
        context.drawImage(bitmap, 0, 0);
        const x = Math.min(bitmap.width - 1, Math.round(across * bitmap.width));
        const y = Math.min(bitmap.height - 1, Math.round(down * bitmap.height));
        const [red = 0, green = 0, blue = 0] = context.getImageData(x, y, 1, 1).data;
        return [red, green, blue] as const;
      },
      [photograph.toString('base64'), at.x, at.y] as const,
    );
  }
  const isRed = ([r, g, b]: readonly [number, number, number]): boolean =>
    r > 150 && g < 90 && b < 90;
  const isBlue = ([r, g, b]: readonly [number, number, number]): boolean =>
    b > 150 && r < 90 && g < 130;

  const near = (a: number, b: number, within: number, what: string): void => {
    expect(Math.abs(a - b), `${what}: ${String(a)} against ${String(b)}`).toBeLessThanOrEqual(
      within,
    );
  };

  // Break caught: a photo stretched by the zoom (its aspect is not the file's), one that is not the size the level says, one that spills over the controls or the page instead of being clipped to its window, and a button
  // or a key that does not reach the stylesheet.
  test('zooms by the buttons and the keys, keeps the photo’s own aspect, and clips it to its window', async ({
    page,
  }) => {
    const { dialog, picture, room, level } = await openLabel(page);
    const whole = await box(picture);
    const window = await box(room);
    near(whole.width / whole.height, ASPECT, 0.01, 'the photo whole has its own aspect');
    expect(whole.height, 'the photo whole fits the window').toBeLessThanOrEqual(window.height + 1);

    await dialog.getByRole('button', { name: 'Zoom in' }).click();
    await expect(level).toHaveText('150%');
    const first = await box(picture);
    near(first.width / whole.width, 1.5, 0.02, 'one step in');
    near(first.width / first.height, ASPECT, 0.01, 'the aspect at 150%');
    await page.keyboard.press('+');
    await expect(level).toHaveText('200%');
    const second = await box(picture);
    near(second.width / whole.width, 2, 0.02, 'two steps in');
    near(second.height / whole.height, 2, 0.02, 'two steps in, tall');
    // Zoomed, the photo is bigger than its window and clipped to it: the window does not grow, nothing scrolls and nothing reaches over the controls.
    expect(second.height).toBeGreaterThan(window.height);
    expect(await room.evaluate((element) => getComputedStyle(element).overflow)).toBe('hidden');
    near((await box(room)).height, window.height, 1, 'the window does not grow with the photo');
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const tools = await box(dialog.getByRole('group', { name: 'Look at the photo closely' }));
    expect(tools.y, 'the tools are under the window').toBeGreaterThanOrEqual(
      window.y + window.height - 1,
    );

    await page.keyboard.press('-');
    await page.keyboard.press('_');
    await expect(level).toHaveText('100%');
    const back = await box(picture);
    near(back.width, whole.width, 1, 'back to the photo whole: wide');
    near(back.x, whole.x, 1, 'back to the photo whole: in the middle');
    near(back.y, whole.y, 1, 'back to the photo whole: and level');
  });

  // Break caught: a photo turned the wrong way, one that is not a quarter, one that spills out of its window when it is turned (a photo on its side is wider than a window that was the right shape for it upright), a turn that
  // stretches it, and a turn that the pixels do not show (the CSS says so and the picture does not).
  test('turns by quarters either way, fits the turned photo to its window, and the marks go where a turn takes them', async ({
    page,
  }) => {
    const { dialog, picture, room, level } = await openLabel(page);
    const window = await box(room);
    let turnedRed = RED;
    let turnedBlue = BLUE;
    const marks = async () => {
      const shape = await box(picture);
      // The pixels are read where the red square and the blue bar must be for the turn the photo has: the fractions are of the photo as it is drawn, turned.
      return {
        shape,
        red: await colourAt(page, shape, turnedRed),
        blue: await colourAt(page, shape, turnedBlue),
      };
    };

    // Upright: the red square is top-left, the blue bar is on the right edge.
    let seen = await marks();
    expect(isRed(seen.red), 'upright: red top-left').toBe(true);
    expect(isBlue(seen.blue), 'upright: blue at the right edge').toBe(true);

    // A quarter to the right: the top-left goes to the top-right and the right edge goes to the bottom. The photo is wider than tall, fits its window, and has its own aspect turned.
    await dialog.getByRole('button', { name: 'Turn right' }).click();
    await expect(level).toHaveText('100%, turned right');
    turnedRed = { x: 1 - RED.y, y: RED.x };
    turnedBlue = { x: 1 - BLUE.y, y: BLUE.x };
    seen = await marks();
    near(seen.shape.width / seen.shape.height, 1 / ASPECT, 0.01, 'a quarter to the right');
    expect(seen.shape.width).toBeLessThanOrEqual(window.width + 1);
    expect(seen.shape.height).toBeLessThanOrEqual(window.height + 1);
    expect(
      Math.min(window.width - seen.shape.width, window.height - seen.shape.height),
      'a turned photo is fitted to its window, as the upright one was',
    ).toBeLessThanOrEqual(2);
    expect(isRed(seen.red), 'right: red top-right').toBe(true);
    expect(isBlue(seen.blue), 'right: blue at the bottom').toBe(true);

    // Upside down.
    await page.keyboard.press('r');
    await expect(level).toHaveText('100%, upside down');
    turnedRed = { x: 1 - RED.x, y: 1 - RED.y };
    turnedBlue = { x: 1 - BLUE.x, y: 1 - BLUE.y };
    seen = await marks();
    near(seen.shape.width / seen.shape.height, ASPECT, 0.01, 'upside down');
    expect(isRed(seen.red), 'upside down: red bottom-right').toBe(true);
    expect(isBlue(seen.blue), 'upside down: blue at the left edge').toBe(true);

    // And back by the left: a quarter to the left of upright puts the red square bottom-left.
    await page.keyboard.press('Shift+r');
    await page.keyboard.press('Shift+r');
    await expect(level).toHaveText('100%');
    await page.keyboard.press('Shift+r');
    await expect(level).toHaveText('100%, turned left');
    turnedRed = { x: RED.y, y: 1 - RED.x };
    turnedBlue = { x: BLUE.y, y: 1 - BLUE.x };
    seen = await marks();
    near(seen.shape.width / seen.shape.height, 1 / ASPECT, 0.01, 'a quarter to the left');
    expect(isRed(seen.red), 'left: red bottom-left').toBe(true);
    expect(isBlue(seen.blue), 'left: blue at the top').toBe(true);
  });

  // Break caught: a zoomed photo that cannot be looked around (the corner with the small print is out of reach), one that can be pulled past its own edge into the grey of the window, and arrows that go the wrong way
  // (they move where the person looks, so the photo goes the other way).
  test('looks around a zoomed photo by the arrow keys and by dragging, and never past its edge', async ({
    page,
  }) => {
    const { dialog, picture, room } = await openLabel(page);
    const window = await box(room);
    for (let step = 0; step < 3; step += 1) await page.keyboard.press('+');
    const centred = await box(picture);
    near(centred.x + centred.width / 2, window.x + window.width / 2, 1, 'zoomed about the middle');

    // An arrow looks to the right: the photo goes to the left, by a quarter of the window, or by as far as the photo reaches where that is less (at 300% a photo as narrow as this one is not much wider than its window).
    await page.keyboard.press('ArrowRight');
    const right = await box(picture);
    const reach = (centred.width - window.width) / 2;
    near(centred.x - right.x, Math.min(window.width * 0.25, reach), 2, 'one arrow to the right');
    for (let step = 0; step < 12; step += 1) await page.keyboard.press('ArrowRight');
    const far = await box(picture);
    near(
      far.x + far.width,
      window.x + window.width,
      1.5,
      'the right edge of the photo is the right edge of the window and goes no further',
    );
    for (let step = 0; step < 12; step += 1) await page.keyboard.press('ArrowDown');
    const low = await box(picture);
    near(low.y + low.height, window.y + window.height, 1.5, 'the bottom edge goes no further');

    // A drag with a mouse (the pointer events of one) takes the photo back by as far as the hand goes, and stops at the edge on the other side.
    const stage = await box(dialog.locator('.ui-photo-viewer__stage'));
    const start = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
    const before = await box(picture);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 60, start.y + 40, { steps: 4 });
    await page.mouse.up();
    const dragged = await box(picture);
    near(dragged.x - before.x, 60, 2, 'dragged across');
    near(dragged.y - before.y, 40, 2, 'dragged down');
    // A pull as long as the photo is tall goes out of the window the photo is in and across the page behind it, and is made of as many drags as it takes to go that far inside the screen: a pull to a point outside the viewport moved nothing in Firefox (its driver delivers no move there, and the photo stayed where the first drag left it), and a hand does not go there either.
    const screen = page.viewportSize() ?? { width: 1280, height: 720 };
    for (let pull = 0; pull < 4; pull += 1) {
      await page.mouse.move(stage.x + 8, stage.y + 8);
      await page.mouse.down();
      await page.mouse.move(screen.width - 2, screen.height - 2, { steps: 4 });
      await page.mouse.up();
    }
    const furthest = await box(picture);
    near(furthest.x, window.x, 1.5, 'the left edge of the photo stops at the window');
    near(furthest.y, window.y, 1.5, 'the top edge of the photo stops at the window');

    // The keys are still heard after the mouse has been on the photo (a press on it moves the focus nowhere out of the viewer).
    await page.keyboard.press('ArrowRight');
    const afterwards = await box(picture);
    expect(
      furthest.x - afterwards.x,
      'an arrow after a drag looks around the photo, to the right',
    ).toBeGreaterThan(10);
  });

  /**
   * A waybill read on a small phone (Run K; the Product Owner's condition of 28 November 2026): at 320 by 568 pixels an officer must be able to read an address at the edge of the label by zooming and panning. The label's
   * address is the six lines of 26 pixels and its small print the eight lines of 14 pixels (`make-label-sample.mjs`), both ending near the right-hand edge. The photo is **read**, not looked at: the print is rendered at a size a
   * person can read (not less than nine CSS pixels high) at a zoom the buttons reach, the print at the edge is inside the window once the photo is panned to that edge, and the controls stay on the screen.
   */
  test('lets an address at the edge of a label be read on a 320 by 568 phone, by zooming and panning', async ({
    page,
  }) => {
    const { dialog, picture, room } = await openLabel(page, { width: 320, height: 568 });
    const screen = { width: 320, height: 568 };
    const stage = await box(room);
    // The window is a usable size on this phone, and the tools and the close are on the screen, each as large as a thumb needs.
    expect(stage.width).toBeGreaterThan(220);
    expect(stage.height).toBeGreaterThan(140);
    for (const name of ['Zoom in', 'Zoom out', 'Close the photo']) {
      const control = await box(dialog.getByRole('button', { name }));
      expect(control.x, `${name} is on the screen`).toBeGreaterThanOrEqual(0);
      expect(control.x + control.width, `${name} is on the screen`).toBeLessThanOrEqual(
        screen.width,
      );
      expect(control.y + control.height, `${name} is on the screen`).toBeLessThanOrEqual(
        screen.height,
      );
      expect(
        Math.min(control.width, control.height),
        `${name} can be pressed`,
      ).toBeGreaterThanOrEqual(40);
    }

    // Whole, the address cannot be read: its lines are a few pixels high.
    const whole = await box(picture);
    const printWhole = (26 * whole.width) / 800;
    expect(printWhole, 'the address, the photo whole').toBeLessThan(9);

    // Zoomed with the button as far as it goes in four presses, the address is large enough to read, and the small print at the edge needs one more.
    for (let step = 0; step < 4; step += 1)
      await dialog.getByRole('button', { name: 'Zoom in' }).click();
    const zoomed = await box(picture);
    expect((26 * zoomed.width) / 800, 'the address after four presses').toBeGreaterThanOrEqual(9);

    // Panned to the right-hand edge, where the lines end, the end of the address lines is inside the window, and the blue bar along the edge is in it too.
    for (let step = 0; step < 16; step += 1) await page.keyboard.press('ArrowRight');
    const right = await box(picture);
    const windowNow = await box(room);
    expect(
      Math.abs(right.x + right.width - (windowNow.x + windowNow.width)),
      'the right edge of the label is the right edge of the window',
    ).toBeLessThanOrEqual(1.5);
    // The address lines end at about four fifths of the label's width: that point of the label is inside the window now.
    const endOfAddress = right.x + (680 / 800) * right.width;
    expect(endOfAddress).toBeGreaterThan(windowNow.x);
    expect(endOfAddress).toBeLessThan(windowNow.x + windowNow.width);
    // Panned along the edge by the arrow keys, each block of print comes into the window in turn: the address (a little above the middle of the label, at about a third to a half of its height), and then the small print
    // under it. The loop is the officer's: a press at a time, and it must arrive within what a hand can do (thirty presses).
    const within = async (fractionOfHeight: number): Promise<boolean> => {
      const picture_ = await box(picture);
      const window_ = await box(room);
      const at = picture_.y + fractionOfHeight * picture_.height;
      return at > window_.y + 4 && at < window_.y + window_.height - 4;
    };
    for (let step = 0; step < 40; step += 1) await page.keyboard.press('ArrowUp');
    let presses = 0;
    while (!(await within(520 / 1200)) && presses < 30) {
      await page.keyboard.press('ArrowDown');
      presses += 1;
    }
    expect(await within(520 / 1200), 'the address is brought into the window by arrow keys').toBe(
      true,
    );
    expect(presses, 'a few presses reach it').toBeLessThan(30);
    while (!(await within(800 / 1200)) && presses < 60) {
      await page.keyboard.press('ArrowDown');
      presses += 1;
    }
    expect(
      await within(800 / 1200),
      'the small print is brought into the window by arrow keys',
    ).toBe(true);
    // Zoomed once more, the small print itself (14 pixels high in the file) can be read.
    await dialog.getByRole('button', { name: 'Zoom in' }).click();
    const most = await box(picture);
    expect(
      (14 * most.width) / 800,
      'the small print at the highest zoom the buttons reach',
    ).toBeGreaterThanOrEqual(9);
    // Everything is still on the screen: the viewer did not grow past the phone.
    const viewer = await box(dialog);
    expect(viewer.x).toBeGreaterThanOrEqual(0);
    expect(viewer.x + viewer.width).toBeLessThanOrEqual(screen.width + 1);
    expect(viewer.y + viewer.height).toBeLessThanOrEqual(screen.height + 1);
  });

  // Break caught: a double tap that does not zoom, one that zooms about the middle and not about the tap (what was tapped slides away), one that does not zoom back out, and one made by two taps far apart in time.
  test('double-taps to zoom in on the point tapped, and back out on the next', async ({ page }) => {
    const { dialog, picture, level } = await openLabel(page);
    const stage = dialog.locator('.ui-photo-viewer__stage');
    const whole = await box(picture);
    // A point of the photo a little off its middle: the point tapped, and what must stay under the finger. (Nearer a corner, zooming about the tap would need a gap beside the photo, which no viewer allows: the photo is held to its edges and the point moves.)
    const at = { x: 0.4, y: 0.4 };
    const tapped = { x: whole.x + whole.width * at.x, y: whole.y + whole.height * at.y };
    const touch = { pointerType: 'touch', pointerId: 11, isPrimary: true };
    // A double tap is two taps within the viewer's window of each other (`DOUBLE_TAP_MS`, 300 ms). Each is sent in one go, inside the page, so that the time between its two taps is the page's and not the protocol's: sent a call at a time, a
    // loaded browser took longer than the window between the taps of the second pair, which was then no double tap and left the photo at 300% (the hosted WebKit run of 4 December 2026).
    const doubleTap = (): Promise<void> =>
      stage.evaluate(
        (element, init) => {
          for (const type of ['pointerdown', 'pointerup', 'pointerdown', 'pointerup']) {
            element.dispatchEvent(
              new PointerEvent(type, { ...init, bubbles: true, cancelable: true, composed: true }),
            );
          }
        },
        { ...touch, clientX: tapped.x, clientY: tapped.y },
      );

    await doubleTap();
    await expect(level).toHaveText('300%');
    const zoomed = await box(picture);
    near(zoomed.width / whole.width, 3, 0.03, 'zoomed to 300%');
    // The part of the photo that was under the finger is still under it.
    near(zoomed.x + zoomed.width * at.x, tapped.x, 3, 'the tapped point stays across');
    near(zoomed.y + zoomed.height * at.y, tapped.y, 3, 'the tapped point stays down');

    await doubleTap();
    await expect(level).toHaveText('100%');
    near((await box(picture)).width, whole.width, 1, 'back to the photo whole');
  });

  // Break caught: a pinch that zooms about the middle of the window and not about the fingers (the thing looked at slides out from between them), or that goes past the limit.
  test('pinches about the point between the fingers', async ({ page }) => {
    const { dialog, picture, level } = await openLabel(page);
    const stage = dialog.locator('.ui-photo-viewer__stage');
    const whole = await box(picture);
    const middle = { x: whole.x + whole.width * RED.x * 2, y: whole.y + whole.height * RED.y * 2 };
    const finger = (id: number, primary: boolean) => ({
      pointerType: 'touch',
      pointerId: id,
      isPrimary: primary,
    });
    // Two fingers 40px apart on either side of the middle, and then 160px apart: four times as far, so four times as big (the level says 400%).
    await stage.dispatchEvent('pointerdown', {
      ...finger(21, true),
      clientX: middle.x - 20,
      clientY: middle.y,
    });
    await stage.dispatchEvent('pointerdown', {
      ...finger(22, false),
      clientX: middle.x + 20,
      clientY: middle.y,
    });
    await stage.dispatchEvent('pointermove', {
      ...finger(21, true),
      clientX: middle.x - 80,
      clientY: middle.y,
    });
    await stage.dispatchEvent('pointermove', {
      ...finger(22, false),
      clientX: middle.x + 80,
      clientY: middle.y,
    });
    await expect(level).toHaveText('400%');
    const zoomed = await box(picture);
    near(zoomed.width / whole.width, 4, 0.04, 'four times as far apart');
    // The point that was between the fingers is still between them.
    const was = { x: (middle.x - whole.x) / whole.width, y: (middle.y - whole.y) / whole.height };
    near(zoomed.x + zoomed.width * was.x, middle.x, 3, 'the point between the fingers: across');
    near(zoomed.y + zoomed.height * was.y, middle.y, 3, 'the point between the fingers: down');
    await stage.dispatchEvent('pointerup', {
      ...finger(22, false),
      clientX: middle.x + 80,
      clientY: middle.y,
    });
    await stage.dispatchEvent('pointerup', {
      ...finger(21, true),
      clientX: middle.x - 80,
      clientY: middle.y,
    });
    await expect(level).toHaveText('400%');
  });

  // Break caught: a zoom that animates when a person asked for less motion, or one that does not move over the token's time when they did not (the stylesheet has the transition and the token is the only clock).
  test('is instant under reduced motion', async ({ page }) => {
    const { picture } = await openLabel(page);
    expect(await picture.evaluate((element) => getComputedStyle(element).transitionDuration)).toBe(
      '0s',
    );
    await page.keyboard.press('+');
    await page.keyboard.press('r');
    expect(await picture.evaluate((element) => getComputedStyle(element).transform)).not.toBe(
      'none',
    );
  });

  test('moves over the motion token when a person has not asked for less', async ({ page }) => {
    const { picture } = await openLabel(page, { reducedMotion: false });
    const seconds = await picture.evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).transitionDuration),
    );
    near(seconds, 0.12, 0.001, 'the transition of the zoom is the token motion.fast');
  });

  // Break caught: a button of the viewer that is under the floor or off the screen on a phone, one that moves when the photo is zoomed, and a window that scrolls for the extra row.
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [768, 1024],
    [1280, 800],
    [1024, 600],
  ] as const) {
    test(`keeps the four tools on the screen at the floor’s size, and still, at ${String(width)} x ${String(height)}`, async ({
      page,
    }) => {
      const { dialog } = await openLabel(page, { width, height });
      const names = ['Zoom out', 'Zoom in', 'Turn left', 'Turn right'];
      const where = async (): Promise<{ y: number; x: number }[]> =>
        Promise.all(
          names.map(async (name) => {
            const found = await box(dialog.getByRole('button', { name }));
            expect(found.height, `${name} is under the floor`).toBeGreaterThanOrEqual(56);
            expect(found.width, `${name} is narrower than the floor`).toBeGreaterThanOrEqual(56);
            expect(found.x, `${name} starts left of the screen`).toBeGreaterThanOrEqual(0);
            expect(found.x + found.width, `${name} ends right of the screen`).toBeLessThanOrEqual(
              width,
            );
            expect(found.y + found.height, `${name} ends below the screen`).toBeLessThanOrEqual(
              height,
            );
            return { x: found.x, y: found.y };
          }),
        );
      const before = await where();
      // Where the buttons draw their words (a tablet and wider) the four are one row, with the level above them and not between them: a fourth button alone on a second row (found by looking at the pictures of Run G2, at 768 px)
      // is a tool lost under the others.
      if (width >= 768) {
        expect(
          new Set(before.map((place) => place.y)).size,
          'the four tools are not on one row',
        ).toBe(1);
      }
      for (let step = 0; step < 3; step += 1) await page.keyboard.press('+');
      await page.keyboard.press('r');
      expect(await where(), 'the tools moved with the photo').toEqual(before);
      const scroll = await dialog.evaluate((element) => ({
        beyond: element.scrollHeight - element.clientHeight,
        across: element.scrollWidth - element.clientWidth,
      }));
      expect(scroll.beyond, 'the viewer scrolls').toBeLessThanOrEqual(1);
      expect(scroll.across, 'the viewer scrolls across').toBeLessThanOrEqual(1);
      // The photo still has room to be looked at: it is the part that gives way.
      expect((await box(dialog.locator('.ui-photo-viewer__stage'))).height).toBeGreaterThanOrEqual(
        60,
      );
    });
  }

  // Break caught: a control that is a bare icon with no border in forced colours, where an icon alone is nothing a person with that setting can find.
  test('draws every tool with a border in forced colours', async ({ page }) => {
    const { dialog } = await openLabel(page, { forcedColors: true });
    for (const name of ['Zoom out', 'Zoom in', 'Turn left', 'Turn right']) {
      const style = await dialog.getByRole('button', { name }).evaluate((element) => {
        const computed = getComputedStyle(element);
        return {
          width: Number.parseFloat(computed.borderTopWidth),
          kind: computed.borderTopStyle,
        };
      });
      expect(style.width, `${name} has a border`).toBeGreaterThanOrEqual(1);
      expect(style.kind, `${name} has a border that is drawn`).not.toBe('none');
    }
  });

  // Break caught: a control, a name or a colour of the new buttons that fails a rule only while the viewer is open and the photo is zoomed and turned, in either theme.
  for (const scheme of ['light', 'dark'] as const) {
    test(`has no violation with the viewer open, zoomed and turned, in the ${scheme} theme`, async ({
      page,
    }) => {
      const { dialog } = await openLabel(page, { scheme });
      await page.keyboard.press('+');
      await page.keyboard.press('+');
      await page.keyboard.press('r');
      await expect(dialog.locator('.ui-photo-viewer__view')).toHaveText('200%, turned right');

      expect(await wcagViolations(page)).toEqual([]);
    });
  }
});
