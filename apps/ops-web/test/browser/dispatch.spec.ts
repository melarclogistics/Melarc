import type { Page } from '@playwright/test';

import { ORDER_A } from '../../src/test-support/confirmation-data';
import { RUN_ID } from '../../src/test-support/run-data';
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
