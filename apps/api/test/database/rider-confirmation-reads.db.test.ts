import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestClient } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { addDays, setRescheduleWindow, weekdayOf } from './support/commitment-fixtures.js';
import { arrangedDeliveryRun, type ArrangedRun } from './support/delivery-runs.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { bundleThatApproves, dayEndsAt2359, loadArrangements } from './support/load-approvals.js';
import { acknowledged, approvedLoad } from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, finding B of the independent review of Batch 11: **the two reads of a rider that the payload review left as observations**, stage by stage, over one parcel, two riders and an officer. The
 * stages are the ones a rider's entitlement changes at: a draft not yet released (the rider holds no call), the release (the rider holds the call and the run is still unnamed to it), the reassignment to another
 * rider, the stop's removal, and the receipt of the load (the run is dispatched and named). At each stage each caller asks the four reads of the parcel: its calls unfiltered, its calls narrowed to the run
 * (`delivery_run_id`), the authorised record of the call (`getRecipientConfirmation`) and the history of its promises (`listDeliveryCommitments`).
 *
 * **The two symptoms are two causes** (the review said not to infer one): the filter's result is the set of calls the rider holds on the stops of the run, and *what an answer names* (the run and the stop on an
 * item, a draft's run being unnamed to a rider until it is dispatched) is another rule; the commitments' history is the holder's, whoever the officer was who approved a change (never told to the rider). **Nothing
 * here widens a rider's reading of stops, runs or another rider's parcels**: a caller that does not hold the call is answered what it was always answered.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/rider-confirmation-reads.db.test.ts`
 */
let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let called: ReturnType<typeof loadArrangements>['called'];
let checkedIn: ReturnType<typeof loadArrangements>['checkedIn'];
let first: ArrangedRider;
let second: ArrangedRider;
const REMOVAL = 'FIXTURE_CALL_READS_REMOVAL';

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  ({ parcel, called, checkedIn } = loadArrangements(routes, vendor, days, officer));
  await dayEndsAt2359(routes);
  first = (await checkedIn()).rider;
  second = (await checkedIn()).rider;
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_note) values ($1, 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC', false)`,
    [REMOVAL],
  );
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

type Shown = 'absent' | 'listed, run unnamed' | 'listed, run named';

/** What one caller is told of one parcel at one stage. */
interface Reading {
  /** The parcel among the calls the caller lists (no filter), and whether its item names the run and the stop. */
  readonly list: Shown;
  /** The parcel among the calls of the run the caller asks for (`delivery_run_id`): **which calls the filter finds is one rule, what an item names is another**. */
  readonly filtered: Shown;
  /** The parcel among the calls of a run it is not on (one that is not there): never found, by anyone. */
  readonly elsewhere: Shown;
  /** `getRecipientConfirmation`. */
  readonly record: number;
  /** `listDeliveryCommitments`. */
  readonly commitments: number;
}

interface Item {
  readonly order_id: string;
  readonly delivery_run_id: string | null;
  readonly delivery_stop_id: string | null;
}

/** What the page of calls a caller asked for says of one parcel. */
async function shownIn(client: TestClient, query: string, order: string): Promise<Shown> {
  const page = await client.get(`${API}/recipient-confirmations?${query}page_size=100`);
  expect(page.status, page.text).toBe(200);
  const item = (page.json() as { items: Item[] }).items.find((each) => each.order_id === order);
  if (item === undefined) return 'absent';
  return item.delivery_run_id === null && item.delivery_stop_id === null
    ? 'listed, run unnamed'
    : 'listed, run named';
}

async function reading(
  client: TestClient,
  asStaff: boolean,
  order: string,
  run: string,
): Promise<Reading> {
  const view = asStaff ? 'view=ALL&' : '';
  return {
    list: await shownIn(client, view, order),
    filtered: await shownIn(client, `${view}delivery_run_id=${run}&`, order),
    elsewhere: await shownIn(client, `${view}delivery_run_id=${randomUUID()}&`, order),
    record: (await client.get(`${API}/orders/${order}/confirmation`)).status,
    commitments: (await client.get(`${API}/orders/${order}/delivery-commitments`)).status,
  };
}

interface Readings {
  readonly holder: Reading;
  readonly other: Reading;
  readonly officer: Reading;
}

/** What the rider named, another rider and an officer of the hub are each told of the parcel on the run. */
async function readings(
  holder: ArrangedRider,
  other: ArrangedRider,
  order: string,
  run: string,
): Promise<Readings> {
  return {
    holder: await reading(holder.client, false, order, run),
    other: await reading(other.client, false, order, run),
    officer: await reading(officer.client, true, order, run),
  };
}

const NOTHING: Reading = {
  list: 'absent',
  filtered: 'absent',
  elsewhere: 'absent',
  record: 404,
  commitments: 404,
};
/** The rider that holds the call of a draft released for its calls: the run and the stop are not named to it until the run is dispatched, in the list and in the narrowing alike. */
const HELD_UNNAMED: Reading = {
  list: 'listed, run unnamed',
  filtered: 'listed, run unnamed',
  elsewhere: 'absent',
  record: 200,
  commitments: 200,
};
const HELD_NAMED: Reading = {
  ...HELD_UNNAMED,
  list: 'listed, run named',
  filtered: 'listed, run named',
};
const OFFICER_ON_THE_RUN: Reading = { ...HELD_NAMED };
const OFFICER_OFF_THE_RUN: Reading = {
  list: 'listed, run unnamed',
  filtered: 'absent',
  elsewhere: 'absent',
  record: 200,
  commitments: 200,
};

let draft: ArrangedRun;
let chosen = '';
let companion = '';

async function etagOfRun(runId: string = draft.id): Promise<string> {
  const read = await officer.client.get(`${API}/delivery-runs/${runId}`);
  expect(read.status, read.text).toBe(200);
  return read.header('etag') ?? '';
}

describe('one parcel on one run: two riders and an officer are told of it, stage by stage', () => {
  // Break caught: a draft that gives its rider a call (or a run) before its release, or a rider told of a parcel of another's draft.
  it('before the release the draft is planning work: no rider holds the call, and the officer reads all four', async () => {
    [chosen = '', companion = ''] = await doorstepOrders(routes, vendor, days, [
      parcel(),
      parcel(),
    ]);
    draft = await arrangedDeliveryRun(routes.admin, {
      orders: [chosen, companion],
      date: days.today,
      rider: first.id,
    });
    expect(await readings(first, second, chosen, draft.id)).toEqual({
      holder: NOTHING,
      other: NOTHING,
      officer: OFFICER_ON_THE_RUN,
    });
  });

  // Break caught: a release that does not begin the rider's calls, a rider that is refused the record or the promises of a parcel it holds, or the narrowing to its run that loses a call the rider holds.
  it('released: the rider holds the call, the record and the history; another rider holds nothing', async () => {
    const released = await officer.client.post(
      `${API}/delivery-runs/${draft.id}/release`,
      {},
      { origin: OPS, headers: { 'If-Match': await etagOfRun(), 'Idempotency-Key': randomUUID() } },
    );
    expect(released.status, released.text).toBe(200);
    expect(await readings(first, second, chosen, draft.id)).toEqual({
      holder: HELD_UNNAMED,
      other: NOTHING,
      officer: OFFICER_ON_THE_RUN,
    });
  });

  // Break caught: a call that stays with the rider who was taken off the run, or one the new rider does not hold.
  it('after the reassignment the second rider holds the call and the first holds nothing', async () => {
    const assigned = await officer.client.post(
      `${API}/delivery-runs/${draft.id}/assign-rider`,
      { rider_id: second.id },
      { origin: OPS, headers: { 'If-Match': await etagOfRun() } },
    );
    expect(assigned.status, assigned.text).toBe(200);
    expect(await readings(second, first, chosen, draft.id)).toEqual({
      holder: HELD_UNNAMED,
      other: NOTHING,
      officer: OFFICER_ON_THE_RUN,
    });
  });

  // Break caught: a stop taken off the draft that leaves its call with the rider.
  it('after the stop is taken off the run nobody but the officer holds it', async () => {
    const removed = await officer.client.post(
      `${API}/delivery-runs/${draft.id}/remove-stop`,
      { stop_ids: [draft.stops[0]], reason_code: REMOVAL },
      { origin: OPS, headers: { 'If-Match': await etagOfRun(), 'Idempotency-Key': randomUUID() } },
    );
    expect(removed.status, removed.text).toBe(200);
    expect(await readings(second, first, chosen, draft.id)).toEqual({
      holder: NOTHING,
      other: NOTHING,
      officer: OFFICER_OFF_THE_RUN,
    });
  });

  // Break caught: a dispatched run whose items do not name it to its rider, a narrowing by it that loses the call, or the record and the promises refused to the rider that holds them.
  it('after the receipt the run is dispatched: it is named to its rider, and every read holds', async () => {
    const [mine = '', alongside = ''] = await doorstepOrders(routes, vendor, days, [
      parcel({ intent: 'RECIPIENT_PAYS' }),
      parcel({ intent: 'RECIPIENT_PAYS' }),
    ]);
    const carrier = await checkedIn();
    const dispatched = await arrangedDeliveryRun(routes.admin, {
      orders: [mine, alongside],
      date: days.today,
      rider: carrier.rider.id,
      released: true,
    });
    for (const each of [mine, alongside]) {
      await called(carrier.rider, each, { outcome: 'confirmed' });
    }
    const approved = await approvedLoad(
      {
        rider: carrier.rider,
        registration: carrier.registration,
        run: dispatched,
        orders: [mine, alongside],
      },
      approver,
      senior,
    );
    const done = await acknowledged(carrier.rider, approved);
    expect(done.status, done.text).toBe(200);
    expect(await readings(carrier.rider, first, mine, dispatched.id)).toEqual({
      holder: HELD_NAMED,
      other: NOTHING,
      officer: OFFICER_ON_THE_RUN,
    });
  });
});

describe('the history of the promises of a parcel', () => {
  const nextOperatingDay = (date: string, from: number): string => {
    let candidate = addDays(date, from);
    while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
    return candidate;
  };

  // Break caught: the officer who approved a change told to the rider, or the history refused to the rider that holds the call.
  it('is read by the rider that holds the call without the officer who approved a change, and the officer reads who', async () => {
    await setRescheduleWindow(routes, 30);
    const [revisable = ''] = await doorstepOrders(routes, vendor, days, [
      parcel({ date: days.day }),
    ]);
    const moved = nextOperatingDay(days.day, 2);
    const etag = String(
      (await officer.client.get(`${API}/orders/${revisable}/delivery-commitments`)).header('etag'),
    );
    const revised = await officer.client.post(
      `${API}/orders/${revisable}/delivery-commitment`,
      {
        committed_date: moved,
        change_reason_code: 'CUSTOMER_DEFERRED',
        requested_by_party: 'RECIPIENT',
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID(), 'If-Match': etag } },
    );
    expect(revised.status, revised.text).toBe(201);
    const rider = (await checkedIn()).rider;
    await arrangedDeliveryRun(routes.admin, {
      orders: [revisable],
      date: moved,
      rider: rider.id,
      released: true,
    });
    interface History {
      readonly items: {
        readonly committed_date: string;
        readonly approved_by_staff_id: string | null;
      }[];
    }
    const heldBy = await rider.client.get(`${API}/orders/${revisable}/delivery-commitments`);
    expect(heldBy.status, heldBy.text).toBe(200);
    expect((heldBy.json() as History).items.map((item) => item.committed_date)).toEqual([
      days.day,
      moved,
    ]);
    expect((heldBy.json() as History).items.map((item) => item.approved_by_staff_id)).toEqual([
      null,
      null,
    ]);
    const read = await officer.client.get(`${API}/orders/${revisable}/delivery-commitments`);
    expect((read.json() as History).items[1]?.approved_by_staff_id).not.toBeNull();
  });
});
