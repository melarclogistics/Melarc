import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { handOver } from './support/handed-over.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * Run H, item 4 (the external review of Stage 7; contract 5.122.0): the list of vendors whose check-in is open (`listHubIntakes`, `state=AWAITING_COUNT&receiving_mode=PHOTO_CHECK_IN`) is narrowed by the server
 * **before** it orders and pages. Its own file because a photo intake shows the rider's declaration (D-D1), which the other file's assertions about the queue of intakes counted blind do not allow in the same database.
 */
const INTAKES = `${API}/hub-intakes`;

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

interface Page {
  readonly items: readonly Record<string, unknown>[];
  readonly next_page_token: string | null;
}

describe('the list of vendors whose check-in is open is narrowed before it is paged (Run H, item 4)', () => {
  // Break caught (Run H, item 4): the vendors whose check-in is open found by thinning the first page the server gave, so that twenty-five vendors waiting for a blind count in front of them left the page empty
  // and the photo intake on the next page the screen never asked for. The mode is the server's filter, applied before the order, the size and the position.
  it('puts the photo intakes on the first page when twenty-five blind-count intakes come before them, and pages them without a gap or a repeat', async () => {
    const ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    const opsB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
    const blind = await handOver(routes, vendor, days, {
      collected: Array.from({ length: 25 }, () => 1),
    });
    const photo = await handOver(routes, vendor, days, { collected: [2, 2, 2], photos: true });
    const photoIds = photo.intakes.map((intake) => intake.id);

    // Unfiltered, the first page of the queue is the twenty-five that waited longest: no photo intake on it.
    const everything = (
      (await ops.client.get(`${INTAKES}?state=AWAITING_COUNT&page_size=25`)).json() as Page
    ).items.map((item) => item.id);
    expect(everything.some((id) => photoIds.includes(id as string))).toBe(false);
    expect(blind.intakes.length).toBe(25);

    // Filtered, the first page holds the photo intakes and nothing else.
    const first = await ops.client.get(
      `${INTAKES}?state=AWAITING_COUNT&receiving_mode=PHOTO_CHECK_IN&page_size=25`,
    );
    expect(first.status, first.text).toBe(200);
    const firstItems = (first.json() as Page).items;
    expect(firstItems.map((item) => item.id).toSorted()).toEqual(photoIds.toSorted());
    expect(firstItems.every((item) => item.receiving_mode === 'PHOTO_CHECK_IN')).toBe(true);
    // The other mode is the other vendors, all of them past the first page's size, and none of the photo ones.
    const blindOnly = (
      (
        await ops.client.get(
          `${INTAKES}?state=AWAITING_COUNT&receiving_mode=BLIND_COUNT&page_size=100`,
        )
      ).json() as Page
    ).items.map((item) => item.id);
    expect(blindOnly.some((id) => photoIds.includes(id as string))).toBe(false);
    expect(blindOnly.length).toBeGreaterThanOrEqual(25);

    // Pages of two follow one another without a gap or a repeat, and end.
    const seen: unknown[] = [];
    let token: string | null = null;
    let pages = 0;
    do {
      const query = `state=AWAITING_COUNT&receiving_mode=PHOTO_CHECK_IN&page_size=2${token === null ? '' : `&page_token=${encodeURIComponent(token)}`}`;
      const page: TestResponse = await ops.client.get(`${INTAKES}?${query}`);
      expect(page.status, page.text).toBe(200);
      const body = page.json() as Page;
      seen.push(...body.items.map((item) => item.id));
      token = body.next_page_token;
      pages += 1;
    } while (token !== null && pages < 10);
    expect((seen as string[]).toSorted()).toEqual(photoIds.toSorted());
    expect(pages).toBe(2);

    // A genuinely empty answer is empty (another hub holds none of them), and another hub's officer is shown none of these.
    const elsewhere = await opsB.client.get(
      `${INTAKES}?state=AWAITING_COUNT&receiving_mode=PHOTO_CHECK_IN&page_size=25`,
    );
    expect(elsewhere.status).toBe(200);
    expect(
      (elsewhere.json() as Page).items.some((item) => photoIds.includes(item.id as string)),
    ).toBe(false);
    // A mode that is not one is refused, naming the parameter.
    const refused = await ops.client.get(`${INTAKES}?receiving_mode=SOMETIMES`);
    expect(refused.status).toBe(400);
    expect(refused.text).toContain('receiving_mode');
  }, 300_000);
});
