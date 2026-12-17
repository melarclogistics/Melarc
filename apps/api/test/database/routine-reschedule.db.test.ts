import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import {
  addDays,
  nextWeekday,
  setRescheduleWindow,
  weekdayOf,
} from './support/commitment-fixtures.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { loadArrangements } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';
import { unsetHubSetting } from './support/unset-setting.js';

/**
 * SLICE-002, task B5 (D-02-19; R2 section 2.2; X66, X67): **a reschedule asked for on the call is applied by rule when it is routine**, in the call's own transaction, and goes to Ops as it always did when it is
 * not. The rule is the database's (`reschedule_judgement`): a definite operating day, inside the hub's window of days from the original date (an OPEN setting: unset, nothing is routine), at the price the parcel
 * was sold at. The tests' own writes are the owner's setting of the window; no real environment has set it.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];

const CORRIDOR = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
if (CORRIDOR === undefined) throw new Error('The seed has a Kasoa corridor zone');

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  ({ parcel, releasedRun } = loadArrangements(routes, vendor, days, officer));
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);
const orders = (facts: readonly DoorstepFacts[]): Promise<readonly string[]> =>
  doorstepOrders(routes, vendor, days, facts);

const versionNow = async (order: string): Promise<string> =>
  (
    await rows<{ id: string }>(
      `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
      [order],
    )
  )[0]?.id ?? randomUUID();

const reschedule = async (
  order: string,
  requestedDate: string | null,
  caller: Pick<Actor, 'client'> = officer,
  staff = true,
): Promise<TestResponse> =>
  caller.client.post(
    `${API}/orders/${order}/confirmation/attempts`,
    {
      contact_version: await versionNow(order),
      outcome: 'reschedule',
      ...(requestedDate === null ? {} : { requested_date: requestedDate }),
    },
    { ...(staff ? { origin: OPS } : {}), headers: { 'Idempotency-Key': randomUUID() } },
  );

const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};
const state = async (order: string): Promise<string | undefined> =>
  (
    await rows<{ state: string }>(`select state from recipient_confirmation where order_id = $1`, [
      order,
    ])
  )[0]?.state;
const commitments = (order: string) =>
  rows<{
    sequence: number;
    committed_date: string;
    change_reason_code: string | null;
    requested_by_party: string | null;
    approved_by_staff_id: string | null;
    superseded_at: string | null;
  }>(
    `select sequence, to_char(committed_date, 'YYYY-MM-DD') as committed_date, change_reason_code, requested_by_party, approved_by_staff_id, superseded_at
       from delivery_commitment where order_id = $1 order by sequence`,
    [order],
  );

describe('a reschedule asked for on the call', () => {
  // Break caught: a window nobody has set taken as open (the rule applied where the owner has said nothing).
  it('goes to Ops as it always did while the hub has no window of days', async () => {
    await unsetHubSetting(routes.admin, HUB_A, 'delivery_reschedule_window_days');
    const [order] = await orders([parcel({ date: days.day })]);
    if (order === undefined) throw new Error('an order');
    const answer = await reschedule(order, operatingAfter(days.day, 2));
    expect(answer.status, answer.text).toBe(201);
    expect(await state(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await commitments(order)).toHaveLength(1);
    expect(
      await rows(
        `select 1 from audit_event where event_code = 'dispatch.commitment.revised' and object_id = $1`,
        [order],
      ),
    ).toHaveLength(0);
  });

  // Break caught: the date not applied, the original lost, the confirmation sent to Ops although the rule accepted it, an officer named for what the recipient asked, no event.
  it('applies a routine date in the call’s own transaction, keeping the original and naming the recipient', async () => {
    await setRescheduleWindow(routes, 14);
    const [order] = await orders([parcel({ date: days.day })]);
    if (order === undefined) throw new Error('an order');
    const target = operatingAfter(days.day, 3);
    const answer = await reschedule(order, target);
    expect(answer.status, answer.text).toBe(201);
    // The call is recorded, the promise has moved, and nothing waits for Ops.
    expect(await state(order)).toBe('AWAITING_ATTEMPT');
    expect(
      await rows(
        `select 1 from recipient_contact_attempt where order_id = $1 and pre_dispatch_outcome = 'reschedule'`,
        [order],
      ),
    ).toHaveLength(1);
    const history = await commitments(order);
    expect(history.map((each) => [each.sequence, each.committed_date])).toEqual([
      [1, days.day],
      [2, target],
    ]);
    expect(history[0]?.superseded_at).not.toBeNull();
    expect(history[1]).toMatchObject({
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
      approved_by_staff_id: null,
      superseded_at: null,
    });
    const events = await rows<{ detail: Record<string, unknown> }>(
      `select detail from audit_event where event_code = 'dispatch.commitment.revised' and object_id = $1`,
      [order],
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.detail).toMatchObject({
      trigger: 'CALL',
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
      committed_date: target,
    });
    // The version the call was about is no longer the one in force: a second call about it is the superseded one.
    expect(
      (await rows(`select 1 from recipient_contact_version where order_id = $1`, [order])).length,
    ).toBeGreaterThan(1);
  });

  // Break caught: a price change applied by rule, a Sunday applied, a date beyond the window applied, a request with no definite date applied.
  it('goes to Ops when any rule is broken: a price that would change, a Sunday, a date beyond the window, no date', async () => {
    await setRescheduleWindow(routes, 14);
    const friday = nextWeekday(days.today, 5, 2);
    const [premium, plain, far, none] = await orders([
      parcel({ zone: CORRIDOR, date: friday }),
      parcel({ date: days.day }),
      parcel({ date: days.day }),
      parcel({ date: days.day }),
    ]);
    if (premium === undefined || plain === undefined || far === undefined || none === undefined) {
      throw new Error('orders');
    }
    const cases: [string, string | null, string][] = [
      [
        premium,
        nextWeekday(friday, 1),
        'a corridor parcel moved off its batch day would carry the fee',
      ],
      [plain, days.sunday, 'a Sunday'],
      [far, addDays(days.day, 20), 'a date beyond the window of the original'],
      [none, null, 'no definite date'],
    ];
    for (const [order, date, why] of cases) {
      const answer = await reschedule(order, date);
      expect(answer.status, `${why}: ${answer.text}`).toBe(201);
      expect(await state(order), why).toBe('DETAILS_CORRECTION_REQUIRED');
      expect(await commitments(order), why).toHaveLength(1);
    }
  });

  // Break caught (A1): a parcel left on the draft of its old day, a rider answered as if it still held a parcel its own call moved away.
  it('takes a parcel off the rider’s draft when the call moves its day, and answers the rider with the state alone', async () => {
    await setRescheduleWindow(routes, 14);
    const ready = await releasedRun([parcel(), parcel()]);
    const [order, other] = ready.orders as [string, string];
    const target = operatingAfter(days.today, 2);
    const answer = await reschedule(order, target, ready.rider, false);
    expect(answer.status, answer.text).toBe(201);
    expect(Object.keys(answer.json() as object).toSorted()).toEqual([
      'contact_version',
      'order_id',
      'state',
    ]);
    expect((await commitments(order)).map((each) => each.committed_date)).toEqual([
      days.today,
      target,
    ]);
    expect(
      await rows(
        `select skip_snapshot ->> 'reason_code' as reason from delivery_stop where order_id = $1 and released_at is not null`,
        [order],
      ),
    ).toEqual([{ reason: 'RESCHEDULED' }]);
    expect(
      await rows(`select 1 from delivery_stop where order_id = $1 and released_at is null`, [
        other,
      ]),
    ).toHaveLength(1);
    expect(
      await rows(
        `select 1 from audit_event where event_code = 'dispatch.commitment.revised' and object_id = $1`,
        [order],
      ),
    ).toHaveLength(1);
  });
});
