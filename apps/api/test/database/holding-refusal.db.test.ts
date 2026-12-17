import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../src/platform/delivery/day-end/delivery-day-end.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import { setRescheduleWindow } from './support/commitment-fixtures.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { holdingArea, noAnswer, post, ruleOf, codeOf } from './support/holding-area.js';
import {
  bundleThatApproves,
  dayEndsAt2359,
  loadArrangements,
  type Ready,
} from './support/load-approvals.js';
import { approvedLoad, acknowledged, staffReads, starts } from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, the second Batch 6 review, section A: **an extension is permission to wait, and nothing more.** A parcel held for its recipient's refusal, or for a change of place or day Ops has
 * not answered, keeps that reason through Senior Ops' queue and the extension: the calls stay closed, the parcel stays off a load, and only the two words lift a refusal. The routes are the
 * real ones end to end, to the approval, the receipt and the start; **`dispatch.run.dispatch` is granted to no bundle**, so the approver holds a fixture bundle. A hold of fourteen days is
 * made by moving the parcel's history back in the test database, its promised day left as today's.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let work: BuiltService;
let area: ReturnType<typeof holdingArea>;
let loads: ReturnType<typeof loadArrangements>;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  await dayEndsAt2359(routes);
  await setRescheduleWindow(routes, 14);
  // An office word places the parcels' road in the zone they are priced for (no alias is seeded).
  const home = SERVICE_ZONES.find((zone) => zone.serviceArea === 'ACCRA_TEMA');
  await routes.admin.query(
    `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, 'refusal road', 'AREA')`,
    [randomUUID(), HUB_A, home?.id],
  );
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  loads = loadArrangements(routes, vendor, days, officer);
  work = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
  area = holdingArea({
    routes,
    officer,
    lane: new DeliveryDayEnd({ database: work.service, clock: new SystemClock() }),
  });
}, 300_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

let next = 0;
const parcel = (more: DoorstepFacts = {}): DoorstepFacts => {
  next += 1;
  return {
    name: `Refusal ${String(next)}`,
    phone: `+2332413${String(10000 + next)}`,
    address: `${String(next)} Refusal Road`,
    date: days.today,
    ...more,
  };
};

/** The parcel's own history moved back by whole days, its promised day left as it is: a hold that old. */
async function heldFor(order: string, count: number): Promise<void> {
  const back = `interval '${String(count)} days'`;
  await routes.admin.query('set session_replication_role = replica');
  try {
    for (const statement of [
      `update recipient_contact_attempt set performed_at = performed_at - ${back} where order_id = $1`,
      `update recipient_contact_version set created_at = created_at - ${back} where order_id = $1`,
      `update delivery_commitment set created_at = created_at - ${back}, superseded_at = superseded_at - ${back} where order_id = $1`,
    ]) {
      await routes.admin.query(statement, [order]);
    }
  } finally {
    await routes.admin.query('reset session_replication_role');
  }
}

const extension = { reason: 'Travelling', vendor_agreement: 'The shop agreed on the telephone' };
const grant = async (order: string): Promise<void> => {
  const answer = await post(senior, `/orders/${order}/hold-extension`, extension);
  expect(answer.status, answer.text).toBe(201);
};
type Party = 'RECIPIENT' | 'VENDOR';
const say = async (order: string, party: Party): Promise<void> => {
  const answer = await post(officer, `/orders/${order}/confirmation/reinstate`, {
    party,
    note: 'Wants it after all',
  });
  expect(answer.status, answer.text).toBe(200);
};
/** Ops's answer to the recipient's request for a place. */
const answerRequest = async (order: string, decision: 'ACCEPT' | 'DECLINE'): Promise<void> => {
  const list = await officer.client.get(`${API}/orders/${order}/delivery-location-change`);
  const [asked] = (list.json() as { items: { id: string }[] }).items;
  const decided = await officer.client.put(
    `${API}/orders/${order}/delivery-location-change`,
    {
      request_id: asked?.id,
      decision,
      ...(decision === 'DECLINE' ? { note: 'Not this way' } : {}),
    },
    {
      origin: OPS,
      headers: { 'If-Match': list.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
  expect(decided.status, decided.text).toBe(200);
};
const poolOrders = async (): Promise<string[]> => {
  const response = await officer.client.get(
    `${API}/ready-pool?service_date=${days.today}&page_size=100`,
  );
  expect(response.status, response.text).toBe(200);
  return (response.json() as { items: { order_id: string }[] }).items.map((item) => item.order_id);
};
const fulfilmentOf = async (order: string): Promise<string> =>
  (
    await area.rows<{ fulfilment_state: string }>(
      `select fulfilment_state from "order" where id = $1`,
      [order],
    )
  )[0]?.fulfilment_state ?? '';
/** The approval as the approver asks it, whatever it answers. */
const approve = async (ready: Ready) => {
  const shown = await staffReads(officer, ready.run.id);
  return approver.client.post(
    `${API}/delivery-runs/${ready.run.id}/approve-load`,
    { review_token: shown.run.review_token ?? '' },
    { origin: OPS, headers: { 'If-Match': shown.etag, 'Idempotency-Key': randomUUID() } },
  );
};

/** One refused parcel on a released draft, held fourteen days and placed in Senior Ops' queue by the clock, then given its one extension. */
async function refusedAndExtended(): Promise<{ ready: Ready; drafted: string; pooled: string }> {
  const ready = await loads.releasedRun([parcel()]);
  const [drafted] = ready.orders;
  const [pooled] = await doorstepOrders(routes, vendor, days, [parcel()]);
  if (drafted === undefined || pooled === undefined) throw new Error('two orders');
  const refusal = {
    outcome: 'unreachable',
    reason_code: 'RECIPIENT_DECLINED',
    note: 'No longer wants it',
  };
  for (const [caller, order] of [
    [ready.rider, drafted],
    [officer, pooled],
  ] as const) {
    const answer = await area.call(caller, order, refusal);
    expect(answer.status, answer.text).toBe(201);
    await heldFor(order, 14);
  }
  await area.tick();
  for (const order of [drafted, pooled]) {
    expect(await area.stateOf(order)).toBe('ESCALATED');
    await grant(order);
  }
  return { ready, drafted, pooled };
}

describe('an extension never lifts a refusal (section A)', () => {
  // Break caught: the extension returning a refused parcel to an ordinary call, so that "give us more time" lets it be confirmed, pooled, approved, received and started.
  it.each<[string, readonly Party[]]>([
    ['neither word', []],
    ['the recipient alone', ['RECIPIENT']],
    ['the Vendor alone', ['VENDOR']],
    ['the recipient then the Vendor', ['RECIPIENT', 'VENDOR']],
    ['the Vendor then the recipient', ['VENDOR', 'RECIPIENT']],
  ])('keeps a refused parcel held until both words stand (%s)', async (_, words) => {
    const lifted = words.length === 2;
    const { ready, drafted, pooled } = await refusedAndExtended();
    for (const party of words) for (const order of [drafted, pooled]) await say(order, party);

    if (lifted) {
      expect(await area.stateOf(drafted)).toBe('AWAITING_ATTEMPT');
    } else {
      for (const order of [drafted, pooled]) {
        expect(await area.listed(order)).toMatchObject({
          category: 'REFUSAL',
          confirmation_state: 'REFUSED',
          contact_owner: 'OPS',
          next_step: 'RECORD_AGREEMENT_AND_VENDOR_CONFIRMATION',
        });
      }
    }

    // The ordinary calls: the rider's on the draft, an officer's on the parcel off any run.
    for (const [caller, order] of [
      [ready.rider, drafted],
      [officer, pooled],
    ] as const) {
      const answer = await area.call(caller, order, { outcome: 'confirmed' });
      if (lifted) {
        expect(answer.status, answer.text).toBe(201);
      } else {
        expect(codeOf(answer)).toBe('STATE_CONFLICT');
        expect(ruleOf(answer)).toBe('awaits_ops');
      }
      expect(await fulfilmentOf(order)).toBe(
        lifted ? 'READY_FOR_DISPATCH' : 'AWAITING_RECIPIENT_CONFIRMATION',
      );
    }
    expect((await poolOrders()).includes(pooled)).toBe(lifted);

    if (!lifted) {
      const approval = await approve(ready);
      const rules = (approval.json() as { details?: { violations?: { rule: string }[] } }).details
        ?.violations;
      expect(rules?.map((violation) => violation.rule)).toContain('held_for_ops');
      const departure = await starts(ready.rider, ready.run.id);
      expect(departure.status, departure.text).not.toBe(200);
      expect(await fulfilmentOf(drafted)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
      return;
    }
    const approved = await approvedLoad(ready, approver, officer);
    const receipt = await acknowledged(ready.rider, approved);
    expect(receipt.status, receipt.text).toBe(200);
    const departure = await starts(ready.rider, ready.run.id);
    expect(departure.status, departure.text).toBe(200);
  });

  // Break caught: a request for another place, or a date, that Ops has not answered being dropped by the extension, so that an ordinary call confirms the old facts over it.
  it('keeps a change still waiting for Ops waiting, and lets a call follow once it is answered', async () => {
    const ready = await loads.releasedRun([parcel()]);
    const [order] = ready.orders;
    if (order === undefined) throw new Error('an order');
    const asked = await area.call(officer, order, {
      outcome: 'address_correction',
      corrected_address: { address: 'Another Street entirely' },
    });
    expect(asked.status, asked.text).toBe(201);
    await heldFor(order, 14);
    await area.tick();
    expect(await area.stateOf(order)).toBe('ESCALATED');
    await grant(order);
    expect(await area.stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    const answer = await area.call(officer, order, { outcome: 'confirmed' });
    expect(ruleOf(answer)).toBe('awaits_ops');
    await answerRequest(order, 'DECLINE');
    const confirmed = await area.call(officer, order, { outcome: 'confirmed' });
    expect(confirmed.status, confirmed.text).toBe(201);
  });

  // Break caught: an agreement made before the refusal confirming the parcel when Ops accepts the place it asked for.
  it('keeps the parcel refused when a place agreed before the refusal is accepted', async () => {
    const ready = await loads.releasedRun([parcel()]);
    const [order] = ready.orders;
    if (order === undefined) throw new Error('an order');
    const asked = await area.call(officer, order, {
      outcome: 'address_correction',
      corrected_address: { address: '99 Refusal Road, back gate' },
      agreement: { agreed_by: 'RECIPIENT', route_workable: false },
    });
    expect(asked.status, asked.text).toBe(201);
    await heldFor(order, 14);
    await area.tick();
    expect(await area.stateOf(order)).toBe('ESCALATED');
    const refused = await area.call(senior, order, {
      outcome: 'unreachable',
      reason_code: 'RECIPIENT_DECLINED',
      note: 'Changed their mind',
    });
    expect(refused.status, refused.text).toBe(201);
    expect(await area.stateOf(order)).toBe('REFUSED');
    await answerRequest(order, 'ACCEPT');
    expect(await area.stateOf(order)).toBe('REFUSED');
    expect(await fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
  });

  // The one-call rule's later-answer check (0229): reachable through Senior Ops' queue. Break caught: an agreement of before a later call that reached the recipient confirming the parcel when its place is accepted.
  it('applies no agreement made before a later call that reached the recipient', async () => {
    const ready = await loads.releasedRun([parcel()]);
    const [order] = ready.orders;
    if (order === undefined) throw new Error('an order');
    const asked = await area.call(officer, order, {
      outcome: 'address_correction',
      corrected_address: { address: '99 Refusal Road, back gate' },
      agreement: { agreed_by: 'RECIPIENT', route_workable: false },
    });
    expect(asked.status, asked.text).toBe(201);
    await heldFor(order, 14);
    await area.tick();
    expect(await area.stateOf(order)).toBe('ESCALATED');
    const reached = await area.call(senior, order, {
      outcome: 'confirmed',
      note: 'Reached: wants it where it was',
    });
    expect(reached.status, reached.text).toBe(201);
    await answerRequest(order, 'ACCEPT');
    expect(await area.stateOf(order)).toBe('AWAITING_ATTEMPT');
    expect(
      await area.rows(`select applied_at from recipient_agreement where order_id = $1`, [order]),
    ).toEqual([{ applied_at: null }]);
  });

  // Break caught: a date the recipient asked for, still unanswered, becoming an ordinary call once time is granted.
  it('keeps a day still waiting for Ops waiting after the extension', async () => {
    const ready = await loads.releasedRun([parcel()]);
    const [order] = ready.orders;
    if (order === undefined) throw new Error('an order');
    const far = new Date(`${days.today}T00:00:00Z`);
    far.setUTCDate(far.getUTCDate() + (far.getUTCDay() === 0 ? 41 : 40));
    if (far.getUTCDay() === 0) far.setUTCDate(far.getUTCDate() + 1);
    const asked = await area.call(officer, order, {
      outcome: 'reschedule',
      requested_date: far.toISOString().slice(0, 10),
    });
    expect(asked.status, asked.text).toBe(201);
    await heldFor(order, 14);
    await area.tick();
    expect(await area.stateOf(order)).toBe('ESCALATED');
    await grant(order);
    expect(await area.stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
  });

  // Break caught: the ordinary case changed: an unanswered parcel escalated and given time is called again.
  it('returns a parcel that only went unanswered to be called again', async () => {
    const ready = await loads.releasedRun([parcel()]);
    const [order] = ready.orders;
    if (order === undefined) throw new Error('an order');
    const missed = await area.call(officer, order, noAnswer);
    expect(missed.status, missed.text).toBe(201);
    const escalated = await post(officer, `/orders/${order}/confirmation/escalate`, {
      reason_code: 'RECIPIENT_NO_DATE',
      note: 'Will not say when',
    });
    expect(escalated.status, escalated.text).toBe(200);
    await grant(order);
    expect(await area.stateOf(order)).toBe('AWAITING_ATTEMPT');
    const reached = await area.call(officer, order, { outcome: 'confirmed' });
    expect(reached.status, reached.text).toBe(201);
  });

  // Break caught: the database itself letting the move the extension used to make, whatever writes it. The statements are the writer's own, under its own context.
  it('refuses at the database the move past a refusal that stands', async () => {
    const [order] = await doorstepOrders(routes, vendor, days, [parcel()]);
    if (order === undefined) throw new Error('an order');
    const refused = await area.call(officer, order, {
      outcome: 'unreachable',
      reason_code: 'RECIPIENT_DECLINED',
      note: 'No longer wants it',
    });
    expect(refused.status, refused.text).toBe(201);
    await heldFor(order, 14);
    await area.tick();
    expect(await area.stateOf(order)).toBe('ESCALATED');
    await routes.admin.query('begin');
    try {
      await routes.admin.query(
        `insert into recipient_hold_extension (order_id, responsible_hub_id, reason, vendor_agreement, approved_by, approved_at, original_deadline, expires_on, late_approval)
         values ($1, $2, 'Travelling', 'The shop agreed', $3, transaction_timestamp(), current_date, current_date + 7, false)`,
        [order, HUB_A, randomUUID()],
      );
      await routes.admin.query('set local role melarc_owner');
      await routes.admin.query(
        `select set_config('melarc.principal_type', 'SYSTEM', true), set_config('melarc.task_capability', 'delivery_plan', true)`,
      );
      await expect(
        routes.admin.query(
          `update recipient_confirmation set state = 'AWAITING_ATTEMPT', escalated_at = null where order_id = $1`,
          [order],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    } finally {
      await routes.admin.query('rollback');
    }
  });
});
