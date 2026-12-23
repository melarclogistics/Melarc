import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../src/platform/delivery/day-end/delivery-day-end.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import { setRescheduleWindow } from './support/commitment-fixtures.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { codeOf, holdingArea, noAnswer, post, ruleOf } from './support/holding-area.js';
import { dayEndsAt2359 } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { insertAdHocSender } from './support/pickups.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';
import { APPROVE_CORRECTION } from './support/terms-agreement.js';

/**
 * SLICE-002, the Batch 6 review's findings 2, 3 and 5 through the real routes and the day-end lane: which days count as failed and what the automatic next day records; an instruction applied only as it
 * says; and a dispute that stays before Senior Ops, an extension whose limits are fixed when it is granted. **Days that pass are made by moving a parcel's own history back**, in the test database alone.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let rider: ArrangedRider;
let work: BuiltService;
let area: ReturnType<typeof holdingArea>;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  await dayEndsAt2359(routes);
  await setRescheduleWindow(routes, 14);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  work = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
  // The record is read once for every call the file makes, and a session is allowed 120 requests a minute: the reads are answered by four sessions in turn (run 51083283528 failed three cases on RATE_LIMITED, which the
  // call then reported as a body with no `contact_version`).
  const readers = await Promise.all(
    Array.from({ length: 4 }, () => routes.actor(BUNDLE_IDS.opsStaff, HUB_A)),
  );
  area = holdingArea({
    routes,
    officer,
    readers,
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
    name: `Repair ${String(next)}`,
    phone: `+2332409${String(10000 + next)}`,
    address: `${String(next)} Repair Street`,
    date: days.today,
    ...more,
  };
};

/** One parcel of today on a released draft of the rider's. */
async function held(more: DoorstepFacts = {}): Promise<{ run: string; order: string }> {
  const [order] = await doorstepOrders(routes, vendor, days, [parcel(more)]);
  if (order === undefined) throw new Error('an order');
  const { id } = await arrangedDeliveryRun(routes.admin, {
    orders: [order],
    date: days.today,
    rider: rider.id,
    released: true,
  });
  return { run: id, order };
}

const call = (
  order: string,
  body: Record<string, unknown>,
  caller: Actor | ArrangedRider = officer,
) => area.call(caller, order, body);
const missed = async (order: string, caller: Actor | ArrangedRider = officer): Promise<void> => {
  const answer = await call(order, noAnswer, caller);
  expect(answer.status, answer.text).toBe(201);
};
/** A day passes over the parcel and the day-end lane runs. */
const pass = async (order: string, count = 1): Promise<void> => {
  await area.age(order, count);
  await area.tick();
};
const noticeKinds = async (order: string): Promise<string[]> =>
  (await area.noticesOf(order)).map((notice) => notice.kind);
const promise = async (order: string) =>
  (
    await area.rows<{
      reason: string | null;
      party: string | null;
      asked: string | null;
      day: string;
    }>(
      `select change_reason_code as reason, requested_by_party as party, requested_date::text as asked, committed_date::text as day
         from delivery_commitment where order_id = $1 and superseded_at is null`,
      [order],
    )
  )[0];
const stateOf = (order: string) => area.stateOf(order);
/** The rule a refusal of a named field answers with (a correction or a contact applying an instruction). */
const violationOf = (response: { json(): unknown }): string | undefined => {
  const details = (
    response.json() as { details?: { rule?: string; violations?: { rule: string }[] } }
  ).details;
  return details?.violations?.[0]?.rule ?? details?.rule;
};
/** A fixture's move of a row with the guards off: a departure or a stop taken off (no bundle is granted the start). */
async function fixture(statement: string, values: unknown[]): Promise<void> {
  await routes.admin.query('set session_replication_role = replica');
  try {
    await routes.admin.query(statement, values);
  } finally {
    await routes.admin.query('reset session_replication_role');
  }
}
/** The calendar days back to the last occurrence of a weekday before today (1 to 7). */
const daysBackTo = (weekday: number): number => {
  const today = new Date(`${days.today}T00:00:00Z`).getUTCDay();
  return (today - weekday + 7) % 7 || 7;
};

describe('which days count as failed (finding 2; AC-SLICE-002-41, AC-SLICE-002-42)', () => {
  // Break caught: the status told while the parcel can still be put back, or only when the day ends although the run has left without it, or told twice.
  it('tells the status when a departed run leaves the parcel behind, not while a draft can take it back', async () => {
    const { run, order } = await held();
    await missed(order, rider);
    await fixture(
      `update delivery_stop set state = 'SKIPPED', released_at = now(), skip_snapshot = '{"reason_code": "CONFIRMATION_FAILED"}'::jsonb where order_id = $1`,
      [order],
    );
    await area.tick();
    expect(await noticeKinds(order)).toEqual([]);
    await fixture(
      `update delivery_run set state = 'DISPATCHED', dispatched_at = now() where id = $1`,
      [run],
    );
    await area.tick();
    expect(await noticeKinds(order)).toEqual(['PARCEL_HELD_STATUS']);
    expect(await stateOf(order)).toBe('ATTEMPTED_NO_ANSWER');
    await pass(order);
    expect(await stateOf(order)).toBe('AWAITING_ATTEMPT');
    expect(await noticeKinds(order)).toEqual(['PARCEL_HELD_STATUS']);
  });

  // Break caught: the automatic next day written as the customer's own request, or as Melarc's fault, or with a date the recipient never asked for.
  it('records the automatic next day as contact that failed, set by the system, and keeps the requested date', async () => {
    const { order } = await held();
    await missed(order);
    await missed(order);
    await pass(order);
    expect(await promise(order)).toMatchObject({
      reason: 'CONTACT_UNSUCCESSFUL',
      party: 'SYSTEM',
      asked: null,
    });
    expect(
      await area.rows(
        `select actor_type, detail ->> 'attribution' as attribution from audit_event where object_id = $1 and event_code = 'dispatch.hold.requeued'`,
        [order],
      ),
    ).toEqual([{ actor_type: 'SYSTEM', attribution: 'CUSTOMER' }]);
    // Two attempts of one day are one failed day.
    expect(await area.listed(order)).toMatchObject({ failed_days: 1, contact_owner: 'RIDER' });
  });

  // Break caught: a corridor's off-day counted against the recipient.
  it('counts a corridor parcel’s miss only on a day its corridor is served', async () => {
    const corridor = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
    if (corridor === undefined) throw new Error('The seed has a corridor zone');
    const wednesday = await held({ zone: corridor });
    const friday = await held({ zone: corridor });
    await missed(wednesday.order);
    await missed(friday.order);
    await pass(wednesday.order, daysBackTo(3));
    await pass(friday.order, daysBackTo(5));
    expect(await area.listed(wednesday.order)).toMatchObject({ failed_days: 0 });
    expect(await area.listed(friday.order)).toMatchObject({ failed_days: 1 });
  });

  // Break caught: a late worker writing a day that has already passed.
  it('lands a late check on a day still to come', async () => {
    const { order } = await held();
    await missed(order);
    // The check runs three days late.
    await pass(order, 3);
    const next = await promise(order);
    expect(next?.reason).toBe('CONTACT_UNSUCCESSFUL');
    expect(next?.day.localeCompare(days.today)).toBeGreaterThanOrEqual(0);
  });

  // Break caught: a day Melarc alone missed breaking the run of failed days, or counted in it.
  it('joins the failed days across a day Melarc missed', async () => {
    const { order } = await held();
    await missed(order);
    await pass(order);
    const melarc = await call(order, {
      outcome: 'unreachable',
      reason_code: 'CONTACT_NOT_POSSIBLE_MELARC',
      note: 'Lines down',
    });
    expect(melarc.status, melarc.text).toBe(201);
    await pass(order);
    expect(await promise(order)).toMatchObject({ reason: 'MELARC_DELAY', party: 'MELARC' });
    await missed(order);
    await pass(order);
    expect(await area.listed(order)).toMatchObject({ failed_days: 2, contact_owner: 'OPS' });
    expect(
      (await noticeKinds(order)).filter((kind) => kind === 'ASSISTANCE_REQUESTED'),
    ).toHaveLength(1);
  });

  // Break caught: misses of a replaced number counted against the new one, the rider kept off the new number, or no second request when it too fails.
  it('counts a changed number from its change, and asks again if the new one fails', async () => {
    const { order } = await held();
    await missed(order);
    await pass(order);
    await missed(order);
    await pass(order);
    expect(
      (await noticeKinds(order)).filter((kind) => kind === 'ASSISTANCE_REQUESTED'),
    ).toHaveLength(1);
    const read = await officer.client.get(`${API}/orders/${order}`);
    const replaced = await officer.client.post(
      `${API}/orders/${order}/recipient-correction`,
      { note: 'The shop gave a new number', recipient: { phone: '+233240000321' } },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(replaced.status, replaced.text).toBe(200);
    expect(await area.listed(order)).toMatchObject({ failed_days: 0, contact_owner: 'RIDER' });
    // The first call of the new number is about a day already passed: it moves the parcel to a day, which the next two calls can then fail.
    await missed(order);
    await pass(order);
    expect(await area.listed(order)).toMatchObject({ failed_days: 0 });
    await missed(order);
    await pass(order);
    await missed(order);
    await pass(order);
    expect(await area.listed(order)).toMatchObject({ failed_days: 2, contact_owner: 'OPS' });
    expect(
      (await noticeKinds(order)).filter((kind) => kind === 'ASSISTANCE_REQUESTED'),
    ).toHaveLength(2);
  });
});

describe('an instruction is applied only as it says (finding 3; X117)', () => {
  const instruction = async (order: string, kind: string, number: string): Promise<string> => {
    const recorded = await post(officer, `/orders/${order}/contact-instructions`, {
      source: 'WHATSAPP',
      kind,
      contact_number: number,
      from_name: 'Ama, the shop',
    });
    expect(recorded.status, recorded.text).toBe(201);
    return (recorded.json() as { instruction_id: string }).instruction_id;
  };
  const contactsOf = (order: string) =>
    area.rows<{ purpose: string }>(`select purpose from order_contact where order_id = $1`, [
      order,
    ]);
  const add = (order: string, purpose: string, source: string, number: string, apply: string) =>
    post(officer, `/orders/${order}/contacts`, {
      purpose,
      phone: number,
      source,
      instruction_id: apply,
    });

  // Break caught: a directions helper made a line to the recipient (or the reverse) because the digits match, a source not the sender's, or a contact kept although its instruction was refused.
  it('refuses the wrong purpose, the wrong source and the wrong parcel, keeping nothing', async () => {
    const { order } = await held();
    const other = await held();
    await missed(order);
    const alternative = await instruction(order, 'ALTERNATIVE_CONTACT', '+233240000401');
    for (const [purpose, source] of [
      ['DIRECTIONS_HELPER', 'VENDOR'],
      ['ALTERNATIVE_LINE', 'OPS'],
    ] as const) {
      const refused = await add(order, purpose, source, '+233240000401', alternative);
      expect(violationOf(refused), `${purpose} ${source}`).toBe('instruction_mismatch');
    }
    expect(await contactsOf(order)).toEqual([]);
    const elsewhere = await add(
      other.order,
      'ALTERNATIVE_LINE',
      'VENDOR',
      '+233240000401',
      alternative,
    );
    expect(violationOf(elsewhere)).toBe('instruction_unknown');
    const newer = await instruction(order, 'ALTERNATIVE_CONTACT', '+233240000402');
    expect(
      violationOf(await add(order, 'ALTERNATIVE_LINE', 'VENDOR', '+233240000401', alternative)),
    ).toBe('instruction_superseded');
    const applied = await add(order, 'ALTERNATIVE_LINE', 'VENDOR', '+233240000402', newer);
    expect(applied.status, applied.text).toBe(201);
    expect(await contactsOf(order)).toEqual([{ purpose: 'ALTERNATIVE_LINE' }]);
  });

  // Break caught: two officers applying one instruction both succeeding, or a second contact kept.
  it('is applied once when two officers apply it at the same moment', async () => {
    const { order } = await held();
    await missed(order);
    const helper = await instruction(order, 'DIRECTIONS_HELPER', '+233240000403');
    const answers = await Promise.all([
      add(order, 'DIRECTIONS_HELPER', 'VENDOR', '+233240000403', helper),
      add(order, 'DIRECTIONS_HELPER', 'VENDOR', '+233240000403', helper),
    ]);
    expect(answers.map((each) => each.status).toSorted()).toEqual([201, 409]);
    expect(await contactsOf(order)).toEqual([{ purpose: 'DIRECTIONS_HELPER' }]);
  });

  // Break caught: a note of the sender's silencing the reminders, or a suggestion restoring the rider.
  it('keeps the reminders and the call with Ops after a note or an unapplied suggestion', async () => {
    const { order } = await held();
    await missed(order);
    await pass(order);
    await missed(order);
    await pass(order);
    await instruction(order, 'ALTERNATIVE_CONTACT', '+233240000404');
    const note = await post(officer, `/orders/${order}/contact-instructions`, {
      source: 'TELEPHONE',
      kind: 'CLARIFICATION',
      note: 'She is at work',
      from_name: 'Ama',
    });
    expect(note.status, note.text).toBe(201);
    expect(await area.listed(order)).toMatchObject({
      contact_owner: 'OPS',
      next_step: 'APPLY_SENDER_INSTRUCTION',
    });
    // Without an actionable instruction the reminder of day seven still goes.
    const other = await held();
    await area.unreachedTwoDays(other.order);
    const clarified = await post(officer, `/orders/${other.order}/contact-instructions`, {
      source: 'TELEPHONE',
      kind: 'CLARIFICATION',
      note: 'I will call her',
      from_name: 'Ama',
    });
    expect(clarified.status, clarified.text).toBe(201);
    await pass(other.order, 5);
    expect(await noticeKinds(other.order)).toContain('HOLD_REMINDER');
  });
});

/** A parcel on which the recipient disputed the fee, then confirmed: it cannot leave until the dispute is answered. */
async function disputedThenConfirmed(): Promise<string> {
  const { order } = await held();
  const disputed = await call(order, {
    outcome: 'unreachable',
    reason_code: 'FEE_DISPUTED',
    note: 'Says the shop pays for delivery',
  });
  expect(disputed.status, disputed.text).toBe(201);
  const confirmed = await call(order, { outcome: 'confirmed' });
  expect(confirmed.status, confirmed.text).toBe(201);
  expect(await stateOf(order)).toBe('CONFIRMED');
  return order;
}
const reviewsOf = async (order: string): Promise<string[]> =>
  (
    await area.rows<{ reason_code: string }>(
      `select reason_code from recipient_escalation where order_id = $1 order by escalated_at`,
      [order],
    )
  ).map((row) => row.reason_code);
const extension = { reason: 'Travelling', vendor_agreement: 'The shop agreed on the telephone' };
/** The calendar date `count` days from today. */
const fromToday = (count: number): string => {
  const date = new Date(`${days.today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
};

describe('a dispute stays before Senior Ops (finding 5)', () => {
  // Break caught: a later confirmation dropping the case out of the fourteenth day's review, a confirmation undone by the review, or a review placed twice.
  it('reviews a confirmed, disputed parcel on the fourteenth day, keeping the confirmation', async () => {
    const order = await disputedThenConfirmed();
    await pass(order, 14);
    await area.tick();
    expect(await reviewsOf(order)).toEqual(['HOLD_REVIEW_14_DAYS']);
    expect(await stateOf(order)).toBe('CONFIRMED');
    expect(await area.listed(order)).toMatchObject({
      category: 'ESCALATED',
      issue: 'FEE_DISPUTED',
      contact_owner: 'OPS',
      next_step: 'SENIOR_REVIEW_RETURN_RECOMMENDED',
      senior_review: { reason_code: 'HOLD_REVIEW_14_DAYS' },
    });
    // In the queue's held view and still a confirmed contact, and still blocked. Its `escalated` filter is the contact's escalation alone, not a senior review.
    const queued = async (query: string) =>
      (
        (
          await officer.client.get(`${API}/recipient-confirmations?page_size=100&${query}`)
        ).json() as { items: { order_id: string; state: string; queue?: { category?: string } }[] }
      ).items.find((item) => item.order_id === order);
    expect(await queued('view=ON_HOLD')).toMatchObject({
      state: 'CONFIRMED',
      queue: { category: 'ESCALATED' },
    });
    expect(await queued('view=CONFIRMED')).toMatchObject({ state: 'CONFIRMED' });
    expect(await queued('view=ON_HOLD&escalated=true')).toBeUndefined();
    expect(
      await area.rows(`select dispute_held from melarc.delivery_order_rows(array[$1::uuid])`, [
        order,
      ]),
    ).toEqual([{ dispute_held: true }]);
  });

  // Break caught: the fourteenth day lost because an officer had already escalated, or recorded twice.
  it('records the fourteenth day once for a parcel an officer had already escalated', async () => {
    const { order } = await held();
    await missed(order);
    const escalated = await post(officer, `/orders/${order}/confirmation/escalate`, {
      reason_code: 'RECIPIENT_NO_DATE',
      note: 'Will not say when',
    });
    expect(escalated.status, escalated.text).toBe(200);
    await pass(order, 14);
    await area.tick();
    expect(await reviewsOf(order)).toEqual(['RECIPIENT_NO_DATE', 'HOLD_REVIEW_14_DAYS']);
  });

  // Break caught: an extension approved early letting the fourteenth day place it anyway, an expiry answered with no review, or a later hold never reviewed.
  it('defers the review to an early extension’s expiry, and gives a later hold its own review', async () => {
    const { order } = await held();
    await missed(order);
    await pass(order, 2);
    const granted = await post(senior, `/orders/${order}/hold-extension`, extension);
    expect(granted.status, granted.text).toBe(201);
    await pass(order, 13);
    expect(await reviewsOf(order)).toEqual([]);
    expect(await area.listed(order)).toMatchObject({ review_on: fromToday(6) });
    await pass(order, 6);
    expect(await reviewsOf(order)).toEqual(['HOLD_EXTENSION_EXPIRED']);
    expect(
      await area.rows(
        `select returned_at is not null as returned from recipient_hold_extension where order_id = $1`,
        [order],
      ),
    ).toEqual([{ returned: true }]);
    // Senior Ops reaches the recipient: the hold ends; a new one later is reviewed on its own fourteenth day.
    const reached = await area.call(senior, order, { outcome: 'confirmed', note: 'Reached' });
    expect(reached.status, reached.text).toBe(201);
    await pass(order, 1);
    // The day after, the confirmation of that day is stale and the parcel is called again.
    await fixture(
      `update recipient_confirmation set state = 'AWAITING_ATTEMPT' where order_id = $1`,
      [order],
    );
    await fixture(
      `update "order" set fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' where id = $1`,
      [order],
    );
    await missed(order);
    await pass(order, 14);
    expect(await reviewsOf(order)).toEqual(['HOLD_EXTENSION_EXPIRED', 'HOLD_REVIEW_14_DAYS']);
  });

  // Break caught: a confirmed, disputed parcel's expiry answered without a task for Senior Ops; an extension of a confirmed parcel, which no rule allows.
  it('returns an expired extension of a disputed parcel confirmed since to Senior Ops, and extends no confirmed one', async () => {
    const { order } = await held();
    const disputed = await call(order, {
      outcome: 'unreachable',
      reason_code: 'FEE_DISPUTED',
      note: 'Says the shop pays for delivery',
    });
    expect(disputed.status, disputed.text).toBe(201);
    const granted = await post(senior, `/orders/${order}/hold-extension`, extension);
    expect(granted.status, granted.text).toBe(201);
    const confirmed = await call(order, { outcome: 'confirmed' });
    expect(confirmed.status, confirmed.text).toBe(201);
    await pass(order, 21);
    expect(await reviewsOf(order)).toEqual(['HOLD_EXTENSION_EXPIRED']);
    expect(await stateOf(order)).toBe('CONFIRMED');
    expect(await area.listed(order)).toMatchObject({
      category: 'ESCALATED',
      issue: 'FEE_DISPUTED',
    });
    const other = await disputedThenConfirmed();
    expect(ruleOf(await post(senior, `/orders/${other}/hold-extension`, extension))).toBe(
      'not_held',
    );
  });

  // Break caught: a zero-fee correction closing a denial, which only the separately authorised act may.
  it('keeps a denied order held after a correction that leaves the recipient nothing to pay', async () => {
    const { order } = await held();
    const denied = await call(order, {
      outcome: 'unreachable',
      reason_code: 'ORDER_DENIED',
      note: 'Says she ordered nothing',
    });
    expect(denied.status, denied.text).toBe(201);
    const etagOf = async (actor: Actor, path: string) =>
      (await actor.client.get(path)).header('etag') ?? '';
    const asked = await officer.client.post(
      `${API}/orders/${order}/payer-correction`,
      { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'The shop pays' },
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(officer, `${API}/orders/${order}`),
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(asked.status, asked.text).toBe(201);
    const correction = (asked.json() as { id: string }).id;
    const approved = await senior.client.post(
      `${API}/payer-corrections/${correction}/decision`,
      APPROVE_CORRECTION,
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(senior, `${API}/payer-corrections/${correction}`),
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(approved.status, approved.text).toBe(200);
    expect(await area.listed(order)).toMatchObject({ category: 'DISPUTE', issue: 'ORDER_DENIED' });
  });

  // Break caught: the two words that answer a refusal in the other order, or after the review placed it, not lifting it.
  it('lifts a refusal with the recipient’s word first, also after the review placed it', async () => {
    const { order } = await held();
    const refused = await call(order, {
      outcome: 'unreachable',
      reason_code: 'RECIPIENT_DECLINED',
      note: 'No longer wants it',
    });
    expect(refused.status, refused.text).toBe(201);
    await pass(order, 14);
    expect(await stateOf(order)).toBe('ESCALATED');
    for (const party of ['RECIPIENT', 'VENDOR']) {
      const word = await post(officer, `/orders/${order}/confirmation/reinstate`, {
        party,
        note: 'Wants it after all',
      });
      expect(word.status, word.text).toBe(200);
    }
    expect(await stateOf(order)).toBe('AWAITING_ATTEMPT');
  });
});

describe('the one extension’s limits (finding 5; AC-SLICE-002-44)', () => {
  /** A parcel whose hold is `heldFor` days old and whose original service date is `originalAgo` days past. */
  async function heldFor(heldDays: number, originalAgo: number): Promise<string> {
    const { order } = await held();
    await missed(order);
    await area.age(order, heldDays);
    await fixture(
      `update delivery_commitment set committed_date = $2::date, default_date = $2::date where order_id = $1 and sequence = 1`,
      [order, fromToday(-originalAgo)],
    );
    return order;
  }
  const grant = async (order: string) => post(senior, `/orders/${order}/hold-extension`, extension);

  // Break caught: a week counted from the approval, an expired date part granted, a grant after the hold's days are gone, or what was granted not recorded.
  it('anchors each limit to its own deadline and never grants a part already over', async () => {
    // Held 17 days (review day 3 days ago), promised 22 days ago: four days left on the hold, the date part over.
    const late = await grant(await heldFor(17, 22));
    expect(late.status, late.text).toBe(201);
    expect(late.json()).toMatchObject({
      original_deadline: fromToday(-3),
      expires_on: fromToday(4),
      delivery_date_limit: null,
      late_approval: true,
    });
    // Held 21 days: the hold's own days are gone, and nothing is granted (the date part alone would be a new rule).
    expect(ruleOf(await grant(await heldFor(21, 21)))).toBe('extension_deadline_passed');
  });

  // Break caught: a limit recalculated from a window or an extension changed after the grant.
  it('keeps the granted date limit when the settings change afterwards', async () => {
    const order = await heldFor(1, 1);
    const granted = await grant(order);
    expect(granted.status, granted.text).toBe(201);
    expect(granted.json()).toMatchObject({ delivery_date_limit: fromToday(20) });
    await setRescheduleWindow(routes, 2);
    try {
      let target = fromToday(18);
      if (new Date(`${target}T00:00:00Z`).getUTCDay() === 0) target = fromToday(19);
      const asked = await call(order, { outcome: 'reschedule', requested_date: target });
      expect(asked.status, asked.text).toBe(201);
      expect((await promise(order))?.day).toBe(target);
    } finally {
      await setRescheduleWindow(routes, 14);
    }
  });

  // Break caught: a grant made before its limit was kept, losing its extra days, or derived from a window set after it.
  it('derives the limit of an earlier grant from the window in force when it was approved', async () => {
    const order = await heldFor(1, 1);
    const granted = await grant(order);
    expect(granted.status, granted.text).toBe(201);
    await fixture(
      `update recipient_hold_extension set date_relief = null, delivery_date_limit = null where order_id = $1`,
      [order],
    );
    await setRescheduleWindow(routes, 2);
    try {
      let target = fromToday(18);
      if (new Date(`${target}T00:00:00Z`).getUTCDay() === 0) target = fromToday(19);
      const asked = await call(order, { outcome: 'reschedule', requested_date: target });
      expect(asked.status, asked.text).toBe(201);
      expect((await promise(order))?.day).toBe(target);
    } finally {
      await setRescheduleWindow(routes, 14);
    }
  });

  // Break caught: a resolution and an approval both landing, or an extension of an individual sender's parcel with nobody to agree.
  it('refuses a hold already resolved, and an individual sender’s parcel', async () => {
    const { order } = await held();
    await missed(order);
    await call(order, { outcome: 'confirmed' });
    expect(ruleOf(await grant(order))).toBe('not_held');
    const individual = await held();
    await missed(individual.order);
    const sender = await insertAdHocSender(routes.admin, { phone: '+233240000555' });
    await fixture(
      `update "order" set vendor_organization_id = null, ad_hoc_sender_id = $2 where id = $1`,
      [individual.order, sender.id],
    );
    const refused = await grant(individual.order);
    expect(codeOf(refused)).toBe('STATE_CONFLICT');
    expect(ruleOf(refused)).toBe('extension_needs_vendor');
  });
});

/**
 * Batch 13, A2 of the second audit: **the one extension is offered by the server, and the offer is the grant's own judgement.** The portal used to offer the action only where the read carried a date limit, a date that exists
 * once an extension was granted: a first grant was never offered, and an extension that had run out was offered again. The read now carries `extension_offer` (migration 0248: the database judges the parcel's facts once,
 * `melarc.hold_extension_terms`, and the writer asks the same judgement; the service adds the caller's standing). **Each case reads the offer as the caller reads it and then asks the grant**: a grant that is offered is
 * accepted with the dates it offered, and one that is not is refused with the rule the offer named. Real routes and the real list; the one fixture is labelled where it stands. Concurrent grants (two Senior Ops on one
 * parcel, one wins) are held by `holding-area-cases.db.test.ts` ("one extension per parcel under two grants at once").
 */
describe('the one extension is offered by the server (Batch 13, A2; AC-SLICE-002-44, AC-SLICE-002-45)', () => {
  // Each test asks sessions of its own: the describes before this one have used the minute's budget of the file's officer and senior (a session is allowed 120 requests a minute, and `area.listed` pages through every held parcel the file has made so far): the
  // tests of the extension ask their own sessions, as the file's last describe, so that how long the earlier ones took never decides whether these are answered.
  beforeEach(async () => {
    officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  });
  const CAPTURE_TO = process.env.MELARC_CAPTURE_HELD_PARCEL_FIXTURES;
  /** With `MELARC_CAPTURE_HELD_PARCEL_FIXTURES=<an existing directory>` the real item of the list is written there, as the page it came in, for the portal's tests to parse. */
  const capture = (name: string, item: unknown): void => {
    if (CAPTURE_TO === undefined) return;
    writeFileSync(
      join(CAPTURE_TO, `${name}.json`),
      `${JSON.stringify({ items: [item], next_page_token: null }, null, 2)}\n`,
    );
  };
  /** The code a refusal of each blocker carries. */
  const REFUSAL_CODE: Readonly<Record<string, string>> = {
    senior: 'INSUFFICIENT_AUTHORITY',
    hold_settings: 'SETTING_MISSING',
    not_held: 'STATE_CONFLICT',
    extension_needs_vendor: 'STATE_CONFLICT',
    extension_used: 'STATE_CONFLICT',
    extension_deadline_passed: 'STATE_CONFLICT',
    extension_physical_hold: 'STATE_CONFLICT',
    extension_order_denied: 'STATE_CONFLICT',
  };
  /** A parcel whose hold is `heldDays` days old and whose original service date is `originalAgo` days past. */
  async function heldFor(heldDays: number, originalAgo: number): Promise<string> {
    const { order } = await held();
    await missed(order);
    await area.age(order, heldDays);
    await fixture(
      `update delivery_commitment set committed_date = $2::date, default_date = $2::date where order_id = $1 and sequence = 1`,
      [order, fromToday(-originalAgo)],
    );
    return order;
  }
  const grant = (reader: Actor, order: string) =>
    post(reader, `/orders/${order}/hold-extension`, extension);
  /** The offer a reader is given for a parcel (it must be there and refused), and the grant's answer to that reader: the refusal the offer named. */
  async function refusedAsOffered(order: string, reader: Actor): Promise<string> {
    const offer = (await area.listed(order, reader))?.extension_offer;
    expect(offer?.can_grant, JSON.stringify(offer)).toBe(false);
    const blocked = offer?.blocked_by ?? '';
    const refused = await grant(reader, order);
    expect(codeOf(refused), refused.text).toBe(REFUSAL_CODE[blocked]);
    if (blocked !== 'senior') expect(ruleOf(refused)).toBe(blocked);
    return blocked;
  }

  // Break caught: an offer that waits for a date only a first grant gives, a grant that does not record what was offered, or a second offer after the grant.
  // AC-SLICE-002-44: clause: the one extension is granted for a first time from what the list offered, with the dates it offered, and no second is possible.
  it('offers the first grant from the list, grants it as offered, and offers no second', async () => {
    const order = await heldFor(1, 1);
    const before = await area.listed(order, senior);
    // The two dates the old screen waited for are absent before a first grant: that is what hid the action.
    expect(before).toMatchObject({ extension_expires_on: null, extension_date_limit: null });
    expect(before?.extension_offer).toEqual({
      can_grant: true,
      blocked_by: null,
      review_on_if_granted: fromToday(20),
      delivery_window_ends_on: fromToday(13),
      delivery_date_limit_if_granted: fromToday(20),
    });
    capture('held-first-grant.senior', before);
    const granted = await grant(senior, order);
    expect(granted.status, granted.text).toBe(201);
    expect(granted.json()).toMatchObject({
      original_deadline: fromToday(13),
      expires_on: fromToday(20),
      delivery_date_limit: fromToday(20),
    });
    // The refreshed read: the extension runs, its dates are the ones offered, and nothing more is offered.
    const after = await area.listed(order, senior);
    expect(after).toMatchObject({
      extension_expires_on: fromToday(20),
      extension_date_limit: fromToday(20),
      review_on: fromToday(20),
    });
    expect(after?.extension_offer).toEqual({
      can_grant: false,
      blocked_by: 'extension_used',
      review_on_if_granted: null,
      delivery_window_ends_on: null,
      delivery_date_limit_if_granted: null,
    });
    capture('held-extension-running.senior', after);
    expect(await refusedAsOffered(order, senior)).toBe('extension_used');
  });

  // Break caught: an ordinary officer offered an act the writer refuses, or the dates withheld from the one who must ask Senior Ops.
  it('tells an ordinary officer that it is Senior Ops’s to grant, with what it would change', async () => {
    const order = await heldFor(1, 1);
    const asked = await area.listed(order, officer);
    expect(asked?.extension_offer).toEqual({
      can_grant: false,
      blocked_by: 'senior',
      review_on_if_granted: fromToday(20),
      delivery_window_ends_on: fromToday(13),
      delivery_date_limit_if_granted: fromToday(20),
    });
    capture('held-first-grant.officer', asked);
    expect(await refusedAsOffered(order, officer)).toBe('senior');
    // Nothing was granted: Senior Ops is still offered it.
    expect((await area.listed(order, senior))?.extension_offer.can_grant).toBe(true);
  });

  // Break caught: an individual sender's parcel offered an extension nobody can agree to.
  it('offers nothing for an individual sender, to Senior Ops too', async () => {
    const individual = await heldFor(1, 1);
    const sender = await insertAdHocSender(routes.admin, { phone: '+233240000556' });
    await fixture(
      `update "order" set vendor_organization_id = null, ad_hoc_sender_id = $2 where id = $1`,
      [individual, sender.id],
    );
    expect((await area.listed(individual, senior))?.extension_offer).toMatchObject({
      can_grant: false,
      blocked_by: 'extension_needs_vendor',
      review_on_if_granted: null,
    });
    expect(await refusedAsOffered(individual, senior)).toBe('extension_needs_vendor');
  });

  // Break caught: an extension offered where the hub's holding numbers are not set (the window is a number of days the owner sets; a value outside 1 to 365 is none).
  it('offers nothing where the hub’s holding numbers are not set', async () => {
    const order = await heldFor(1, 1);
    await setRescheduleWindow(routes, 0);
    try {
      expect((await area.listed(order, senior))?.extension_offer).toMatchObject({
        can_grant: false,
        blocked_by: 'hold_settings',
        delivery_window_ends_on: null,
      });
      expect(await refusedAsOffered(order, senior)).toBe('hold_settings');
    } finally {
      await setRescheduleWindow(routes, 14);
    }
    // The numbers back, the same parcel is offered it again.
    expect((await area.listed(order, senior))?.extension_offer.can_grant).toBe(true);
  });

  // Break caught: a returned review offered the extension again because its date limit is still on the parcel.
  it('offers nothing once the extension has run out, although its date limit stays on the parcel', async () => {
    const order = await heldFor(1, 1);
    expect((await grant(senior, order)).status).toBe(201);
    await area.age(order, 21);
    await area.tick();
    await area.tick();
    const returned = await area.listed(order, senior);
    // The shape the old rule offered the action on: a date limit, and no running extension.
    expect(returned?.extension_expires_on).toBeNull();
    expect(returned?.extension_date_limit).not.toBeNull();
    expect(returned).toMatchObject({ category: 'ESCALATED' });
    capture('held-extension-returned.senior', returned);
    expect(await refusedAsOffered(order, senior)).toBe('extension_used');
  });

  // Break caught: a later hold on an order that already had its extension offered one again. FIXTURE: the extension's approval is moved before the hold's start, the shape a later hold leaves.
  it('offers nothing for a later hold on an order that already had its extension', async () => {
    const order = await heldFor(1, 1);
    expect((await grant(senior, order)).status).toBe(201);
    await fixture(
      `update recipient_hold_extension set approved_at = approved_at - interval '3 days' where order_id = $1`,
      [order],
    );
    const later = await area.listed(order, senior);
    expect(later?.extension_expires_on).toBeNull();
    expect(later?.extension_date_limit).not.toBeNull();
    expect(await refusedAsOffered(order, senior)).toBe('extension_used');
  });

  // Break caught: a grant offered after the hold's own days are gone, or its dates given where nothing can be granted.
  it('tells that the hold’s days are gone, with no date offered', async () => {
    const order = await heldFor(21, 21);
    expect((await area.listed(order, senior))?.extension_offer).toEqual({
      can_grant: false,
      blocked_by: 'extension_deadline_passed',
      review_on_if_granted: null,
      delivery_window_ends_on: null,
      delivery_date_limit_if_granted: null,
    });
    expect(await refusedAsOffered(order, senior)).toBe('extension_deadline_passed');
  });

  // THE APPROVED RULE (the owner's decision 3 of 22 December 2026), held in one matrix: the one seven-day extension is offered and granted for a contact failure, a wrong contact awaiting correction, a pending arrangement and a
  // postponement, and a refusal or a disputed fee MAY have the extra waiting time (its restriction and its escalation stay: an extension lifts neither); it is NOT offered or granted for an order denied, a missing parcel, damage, an
  // unresolved physical discrepancy or a physical investigation, and **a physical or denied-order restriction controls whatever other reason coexists and whatever label the parcel carries** (an escalated one included). The server
  // offer, the locked grant and the list the screen draws are the same judgement (`melarc.hold_extension_terms`, which asks the restriction the category reads), so the offer is asked of the same reader the grant is made by.
  // AC-SLICE-002-44: clause: the one extension is offered and granted from the server's own terms for a hold of an eligible kind within the hold's days, and the list tells the category and the issue beside the offer.
  it('offers and grants the one extension for the kinds of hold the owner approved, a refusal and a disputed fee included, and for none under a physical or denied-order restriction, however it is labelled', async () => {
    // This test makes many parcels and many requests: it asks them of sessions of its own, since a session is allowed 120 a minute and the rest of the file shares its officer and its senior.
    const own = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    const boss = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
    const heldAlone = async (): Promise<string> => {
      const { order } = await held();
      await missed(order, own);
      await area.age(order, 1);
      await fixture(
        `update delivery_commitment set committed_date = $2::date, default_date = $2::date where order_id = $1 and sequence = 1`,
        [order, fromToday(-1)],
      );
      return order;
    };
    const deny = async (order: string, reason: string): Promise<void> => {
      const made = await call(
        order,
        { outcome: 'unreachable', reason_code: reason, note: 'Said so' },
        own,
      );
      expect(made.status, made.text).toBe(201);
    };
    const kinds: Record<string, readonly [number, (order: string) => Promise<void>]> = {
      contact: [0, () => Promise.resolve()],
      arrangement: [
        0,
        async (order) => {
          const made = await call(order, { outcome: 'reschedule', note: 'Nothing agreed' }, own);
          expect(made.status, made.text).toBe(201);
        },
      ],
      refusal: [0, (order) => deny(order, 'RECIPIENT_DECLINED')],
      fee: [0, (order) => deny(order, 'FEE_DISPUTED')],
      denied: [0, (order) => deny(order, 'ORDER_DENIED')],
      deniedReviewed: [13, (order) => deny(order, 'ORDER_DENIED')],
      feeReviewed: [13, (order) => deny(order, 'FEE_DISPUTED')],
      refusalReviewed: [13, (order) => deny(order, 'RECIPIENT_DECLINED')],
      contactReviewed: [13, () => Promise.resolve()],
      contactEscalated: [
        0,
        async (order) => {
          const escalated = await post(own, `/orders/${order}/confirmation/escalate`, {
            reason_code: 'RECIPIENT_NO_DATE',
            note: 'Will not say when',
          });
          expect(escalated.status, escalated.text).toBe(200);
        },
      ],
      physical: [0, (order) => physicalHold(order, 'MISSING')],
      damaged: [0, (order) => physicalHold(order, 'DAMAGED')],
      // A refusal that is also a physical hold: the restriction that controls is the physical one, whatever eligible reason coexists with it.
      refusalAndPhysical: [
        0,
        async (order) => {
          await deny(order, 'RECIPIENT_DECLINED');
          await physicalHold(order, 'MISSING');
        },
      ],
      // An unresolved report that the parcel is not where the load says (a row no route makes here: the rider's report needs an approved load, so it is built as a fixture).
      reportedMissing: [
        0,
        async (order) => {
          const [stop] = await routes.rows<{ run: string }>(
            'select delivery_run_id as run from delivery_stop where order_id = $1 limit 1',
            [order],
          );
          const approval = randomUUID();
          await routes.admin.query('begin');
          try {
            await routes.admin.query('set local session_replication_role = replica');
            await routes.admin.query(
              `insert into delivery_run_approval (id, delivery_run_id, responsible_hub_id, rider_id, service_date, approved_by, state, ended_at, ended_cause)
               values ($1, $2, $3, $4, $5, $6, 'WITHDRAWN', clock_timestamp(), 'LOAD_DISCREPANCY')`,
              [approval, stop?.run, HUB_A, rider.id, days.today, randomUUID()],
            );
            await routes.admin.query(
              `insert into delivery_load_discrepancy (id, delivery_run_id, responsible_hub_id, approval_id, reported_by, kind, order_id, note)
               values ($1, $2, $3, $4, $5, 'MISSING', $6, 'Not in the bag')`,
              [randomUUID(), stop?.run, HUB_A, approval, rider.id, order],
            );
            await routes.admin.query('commit');
          } catch (error) {
            await routes.admin.query('rollback');
            throw error;
          }
        },
      ],
    };
    /** A parcel kept by a physical hold of the kind (a missing or a damaged one): the hub's own record of an incident. */
    async function physicalHold(order: string, kind: 'MISSING' | 'DAMAGED'): Promise<void> {
      await routes.admin.query(
        `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
         values ($1, $2, $3, $4, 'RIDER', $5, $6, $7)`,
        [randomUUID(), order, HUB_A, kind, rider.id, 'INC-OFFER-' + kind, officer.identity.id],
      );
    }
    const observed: Record<string, unknown> = {};
    for (const [kind, [more, arrange]] of Object.entries(kinds)) {
      const order = await heldAlone();
      await arrange(order);
      if (more > 0) await pass(order, more);
      const item = await area.listed(order, boss);
      // The real reads the screen's words are judged on: what is offered for a refusal and a disputed fee (more time, and the restriction stays), and what is refused for a physical hold and for an order denied, under the
      // dispute and after the review (the label of the review never hides it).
      if (kind === 'refusal') capture('held-refusal.senior', item);
      if (kind === 'fee') capture('held-fee.senior', item);
      if (kind === 'physical') capture('held-physical.senior', item);
      if (kind === 'denied') capture('held-denied.senior', item);
      if (kind === 'deniedReviewed') capture('held-denied-reviewed.senior', item);
      const granted = await grant(boss, order);
      observed[kind] = [
        item?.category,
        item?.issue,
        item?.extension_offer.can_grant,
        item?.extension_offer.blocked_by,
        granted.status,
        granted.status === 201 ? null : ruleOf(granted),
      ];
    }
    const GRANTED = [true, null, 201, null] as const;
    const NOT_PHYSICAL = [
      false,
      'extension_physical_hold',
      409,
      'extension_physical_hold',
    ] as const;
    expect(observed).toEqual({
      contact: ['CONTACT', null, ...GRANTED],
      arrangement: ['ARRANGEMENT', null, ...GRANTED],
      // A refusal and a disputed fee may have the time; the restriction stays and the extension lifts neither (the cases of the refusal and of the dispute above and below).
      refusal: ['REFUSAL', 'REFUSAL', ...GRANTED],
      fee: ['DISPUTE', 'FEE_DISPUTED', ...GRANTED],
      // An order denied is excluded, before the review and after it: the label of the review never hides the restriction under it.
      denied: [
        'DISPUTE',
        'ORDER_DENIED',
        false,
        'extension_order_denied',
        409,
        'extension_order_denied',
      ],
      deniedReviewed: [
        'ESCALATED',
        'ORDER_DENIED',
        false,
        'extension_order_denied',
        409,
        'extension_order_denied',
      ],
      feeReviewed: ['ESCALATED', 'FEE_DISPUTED', ...GRANTED],
      refusalReviewed: ['ESCALATED', 'REFUSAL', ...GRANTED],
      contactReviewed: ['ESCALATED', null, ...GRANTED],
      contactEscalated: ['ESCALATED', null, ...GRANTED],
      physical: ['PHYSICAL', null, ...NOT_PHYSICAL],
      damaged: ['PHYSICAL', null, ...NOT_PHYSICAL],
      refusalAndPhysical: ['PHYSICAL', 'REFUSAL', ...NOT_PHYSICAL],
      reportedMissing: ['PHYSICAL', null, ...NOT_PHYSICAL],
    });
  });
});
