import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deferWhileTheHubIsClosed } from '../../src/test-support/hub-day.js';
import { nextOperatingDay } from '../../src/pickup/booking-rules.js';
import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import type { TextMessageSender } from '../../src/platform/auth/ports/text-message-sender.port.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import {
  DeliveryDayEnd,
  deliveryDayEndTask,
} from '../../src/platform/delivery/day-end/delivery-day-end.js';
import {
  DeliveryStateGauges,
  type DeliveryCaseReading,
} from '../../src/platform/delivery/state-gauges/delivery-state-gauges.js';
import {
  firingAlerts,
  parseExposition,
  type Scrape,
} from '../../src/platform/metrics/alert-rules.js';
import { BoundedMetrics } from '../../src/platform/metrics/bounded.metrics.adapter.js';
import type { DeliveryCaseState } from '../../src/platform/metrics/delivery-signals-vocabulary.js';
import { renderExposition, type GaugeReading } from '../../src/platform/metrics/exposition.js';
import { createLanePolicy, OPEN_SETTINGS } from '../../src/platform/notifications/lane-policy.js';
import { NotificationLane } from '../../src/platform/notifications/notification-lane.js';
import { NotificationStore } from '../../src/platform/notifications/notification-store.js';
import {
  templateFor,
  templateOf,
  wordingDigest,
  type Template,
} from '../../src/platform/notifications/templates.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { holdingArea } from './support/holding-area.js';
import {
  bundleThatApproves,
  dayEndsAt2359,
  loadArrangements,
  seniorBundleThatApproves,
} from './support/load-approvals.js';
import {
  acknowledged,
  approvedLoad,
  recalls,
  recorded,
  reports,
  resolves,
  staffReads,
  type Approved,
} from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { runEffectsOf } from './support/negative-access.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import { startVendorRoutes, type VendorRoutes } from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part E, item 3 (the owner's order of 21 December 2026): **four incidents of the delivery day, rehearsed.** Each is made on the **real handlers** (the application's routes, the real notification lane and the
 * real day-end task) over a real PostgreSQL, on disposable data, with a **capture-only sender** (no provider, no live message, no external alert is reached). Each shows, in this order: **the arrangement** (made with the administrator's
 * connection and the hub's own settings, never a wait: the readings an alert reads are stamped as the minutes they would have been scraped, as `identity-administration-alerts.db.test.ts` stamps them); **the observed signal**
 * (the series the incident moved, written by the registry as its private endpoint would serve it, parsed, and judged by the rules of `alert-rules.ts`: which alert fires, at which severity); **the persisted result** (rows read
 * from `observe()`, never from the application's own view); **the runbook's action, taken exactly as OBSERVABILITY_AND_RECOVERY.md section 4.3g says it** (only operations that exist: the officer's reads, `approveDeliveryRunLoad`,
 * `recordDeliveryRunLoadReceipt`, `resolveLoadDiscrepancy`, `recallDeliveryRunLoad`, the next check of the lane; **a step that is a telephone call is a person's and is named, not simulated**); **the final check** (the state the runbook
 * names, and that the alert clears); and **what prevents a duplicate** (the second send, the second receipt, the second expiry).
 *
 * **A rehearsed incident is not a rule's unit test.** `alert-rules.test.ts` holds each rule to its threshold on made-up readings, and `delivery-run-signals`, `recipient-signals` and `delivery-notice-signals` (`.db.test.ts`) hold each
 * count to one committed act; this file takes an incident from its cause to its repair across the handlers, and fails if the runbook says what the platform does not do.
 *
 * - **1. An interrupted send** (§4.3g step 6): the provider answered and the lane could not write that down. The text is not sent again by the lane, by the officer's early send (`sendPreDeliverySms` finds it decided) or by
 *   another check; it ends `FAILED` with the outcome `UNKNOWN`, the alert is `delivery_notice_outcome_uncertain`, and the recipient is told by telephone (a person's step).
 * - **2. A delayed expiry** (§4.3g step 4): the day-end lane has not run past the cutoff. The rider's receipt and the officer's approval are refused by the day; the draft stands unexpired; the lane's silence is
 *   `delivery_day_end_checks_missed`; the next check expires it once and a second changes nothing.
 * - **3. A conflicting receipt** (§4.3g step 2): a receipt is refused because the approval is no longer true, the officer approves again, records the receipt on the rider's word, and the rider's queued acknowledgement arrives:
 *   one receipt, one consumed approval, one expectation of cash for each parcel owed, no second event.
 * - **4. An unreconciled parcel** (§4.3g step 3): a parcel is missing at the receipt and, in a second load, after it. The report is the alert; the officer resolves it with `resolveLoadDiscrepancy`; **the parcel stays held and
 *   accountable** (a hold with its incident, its holder, not available, its cash still expected): the alert clears and the hold does not. **Nothing here releases a hold: there is no operation that does.**
 * - **5. A case that outlives its alert and its counters** (§4.3h, Batch 13, F7): the alert has cleared and the process has restarted, and a parcel is held, a load was approved and never received, a report is open and a parcel is
 *   not recovered. The counters say nothing of any of them; the officer's reads of the runbook find all four after the restart, and each leaves the lookup by the act that ends it and by no clock. **The four state gauges of the
 *   worker (the owner's decision 6 of 22 December 2026) read the same four cases** as numbers and as the age of the oldest, from the database and by nothing a process kept: before the alert has cleared, after it and after a restarted
 *   worker, and each resolution takes its case out of its own count and no other.
 *
 * **A closed day (decision 5 of 22 December 2026):** the rehearsal of an unreconciled parcel (the first case of rehearsal 4) makes a run through the planning route for today, which the hub refuses on a day it does not work, so that one case defers itself first, with its reason, on such a day; every other rehearsal arranges fixtures and runs on every day. The day-end rehearsal is the last of the file and puts
 * the hub's cutoff back where it found it.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/delivery-day-rehearsals.db.test.ts`
 */
const MINUTE = 60_000;
const clock = new SystemClock();
/** The worker's own registry, as its private endpoint serves it: not the API's. */
const metrics = new BoundedMetrics({ policy: 'throw', clock });
const RUNS = `${API}/delivery-runs`;
const recipientPays = { intent: 'RECIPIENT_PAYS' } as const;
const noSignal = new AbortController().signal;

let routes: VendorRoutes;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let seniorApprover: Actor;
let work: BuiltService;
let dayEnd: DeliveryDayEnd;
let area: ReturnType<typeof holdingArea>;
let loads: ReturnType<typeof loadArrangements>;
let sent: { destination: string; text: string }[] = [];
let answer: Awaited<ReturnType<TextMessageSender['send']>> | undefined;
/** What the sender does between the provider's asking and its answer: how a test interrupts a send. */
let whileAsked: (() => Promise<void>) | undefined;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  await dayEndsAt2359(routes);
  days = await manifestDays(routes.admin);
  const vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  seniorApprover = await routes.actor(await seniorBundleThatApproves(routes), HUB_A);
  loads = loadArrangements(routes, vendor, days, officer);
  work = buildService(routes.database, { poolMax: 4, login: WORKER_RUNTIME_ROLE });
  dayEnd = new DeliveryDayEnd({ database: work.service, clock });
  area = holdingArea({ routes, officer, lane: dayEnd });
  await setting('delivery_morning_sms_time', '00:00');
}, 300_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

// ---- the lanes, with a sender that reaches nobody --------------------------------------------------------------------------

/** A hub setting as the owner would set it: a new version, effective now. */
async function setting(key: string, value: unknown, scope = ''): Promise<void> {
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     select gen_random_uuid(), $1, $2, $3, coalesce(max(h.version), 0) + 1, $4::jsonb, 'test', clock_timestamp(), $5
       from hub_setting as h where h.hub_id = $1 and h.setting_key = $2 and h.scope_ref = $3`,
    [HUB_A, key, scope, JSON.stringify(value), randomUUID()],
  );
}

/** The hub's end of day, as a new version of the setting that takes effect now: how a rehearsal says that the cutoff has passed. */
const setDayEnd = (time: string): Promise<void> => setting('delivery_operating_day_end', time);

/** A test-only approval of the draft words, so that sending can be exercised; nothing in the application approves a word. */
const approvedForTest = (
  kind: string,
  version: number,
  parameters?: Readonly<Record<string, string>>,
): Template | undefined => {
  const found =
    parameters === undefined ? templateOf(kind, version) : templateFor(kind, version, parameters);
  return found === undefined
    ? undefined
    : {
        ...found,
        approvedBy: 'Test fixture',
        approvedOn: '2026-01-01',
        approvedDigest: wordingDigest(found),
      };
};
const sender: TextMessageSender = {
  send: async (message) => {
    sent.push({ destination: message.destination, text: message.text });
    if (whileAsked !== undefined) await whileAsked();
    return answer ?? { outcome: 'ACCEPTED', providerMessageRef: randomUUID() };
  },
  status: () => Promise.resolve({ state: 'PENDING' }),
};
const lane = (): NotificationLane =>
  new NotificationLane({
    store: new NotificationStore({
      database: work.service,
      clock,
      workerId: `rehearsal-${randomUUID()}`,
    }),
    sender,
    policy: createLanePolicy({ realProvider: false, settings: OPEN_SETTINGS }),
    logger: work.logs.logger,
    metrics,
    leaseMs: 30_000,
    firstReceiptCheckMs: 0,
    receiptHoldMs: 60_000,
    random: () => 0.5,
    templates: approvedForTest,
    batch: { envelopes: 200, sends: 200, receipts: 0 },
  });
const deliver = async (): Promise<void> => {
  await lane().runOnce(noSignal);
};
/** One check of the day-end lane as the worker runs it, counted in the worker's registry. */
const task = () =>
  deliveryDayEndTask({
    lane: dayEnd,
    logger: work.logs.logger,
    metrics,
    clock,
    intervalMs: 15 * MINUTE,
  });
/** Everything outstanding has left the lane, so that a case reads only its own. */
async function clear(): Promise<void> {
  await task().run(noSignal);
  await deliver();
  await deliver();
  sent = [];
  answer = undefined;
  whileAsked = undefined;
}

// ---- the readings an alert reads --------------------------------------------------------------------------------------------

/** The worker's gauge that says it is alive (the lane-missed rule reads a lane that says nothing from a worker that is gone). */
const ALIVE: GaugeReading = { name: 'credential_delivery_oldest_due_age_seconds', value: 0 };
const apiReading = (minutes: number): Scrape => ({
  at: minutes * MINUTE,
  instance: 'api-1',
  samples: parseExposition(renderExposition(routes.metrics.snapshot(), [])),
});
const workerReading = (minutes: number): Scrape => ({
  at: minutes * MINUTE,
  instance: 'worker-1',
  samples: parseExposition(renderExposition(metrics.snapshot(), [ALIVE])),
});
const DELIVERY_ROWS = ['Delivery loads', 'Delivery notices', 'Delivery day end'];
/** The alerts of the delivery day that fire on a history of readings, with their severities. */
const firing = (history: readonly Scrape[]): string[] =>
  firingAlerts(history)
    .filter((rule) => DELIVERY_ROWS.includes(rule.alert))
    .map((rule) => `${rule.id} ${rule.severity}`)
    .toSorted();
/** The reading at a place of a history (a negative place counts from the end): a history without it is the test's own mistake. */
const reading = (history: readonly Scrape[], index: number): Scrape => {
  const found = history.at(index);
  if (found === undefined) throw new Error('the history has no such reading');
  return found;
};
const failing = (message: string): never => {
  throw new Error(message);
};
/** How much a series grew between two readings of the same registry. */
const grew = (before: Scrape, after: Scrape, series: string): number =>
  (after.samples.get(series) ?? 0) - (before.samples.get(series) ?? 0);
const received = (method: string, result: string) =>
  `delivery_run_receipts_total{method="${method}",result="${result}"}`;

const HELD_AS_NOT_RECOVERED = 'delivery_run_recalls_total{event="HELD_AS_NOT_RECOVERED"}';
/** What a restarted process serves: a registry with no history, read as its private endpoint would read it. */
const restartedReading = (minutes: number): Scrape => ({
  at: minutes * MINUTE,
  instance: 'api-1',
  samples: parseExposition(
    renderExposition(new BoundedMetrics({ policy: 'throw', clock }).snapshot(), []),
  ),
});

interface Lookup {
  readonly held: { order: string; category: string; age: number | null; custody: string | null }[];
  readonly unreceived: { run: string; expired: boolean }[];
  readonly open: Record<string, number>;
  readonly notRecovered: { order: string; recorded: boolean }[];
}

/**
 * The lookup of OBSERVABILITY_AND_RECOVERY.md section 4.3h, made as an officer makes it and by nothing else: the held parcels of the hub (`listHeldParcels`, every page), then the runs of the day (`listDeliveryRuns`, a draft and a
 * dispatched run, every page) and each one's own read (`getDeliveryRun`: its approval and receipt, its open reports, its recall). No table is read and nothing is written. Only the cases a test arranged are kept, so that the
 * other rehearsals' cases, which stand in the same database, do not read as this one's.
 */
async function lookup(mine: {
  readonly orders: readonly string[];
  readonly runs: readonly string[];
}): Promise<Lookup> {
  const held = (await area.holding())
    .filter((each) => mine.orders.includes(each.order_id))
    .map((each) => ({
      order: each.order_id,
      category: each.category,
      age: each.age_days,
      custody: (each as unknown as { custody?: string }).custody ?? null,
    }))
    .toSorted((a, b) => a.order.localeCompare(b.order));
  const day: string[] = [];
  for (const state of ['DRAFT', 'DISPATCHED']) {
    let token = '';
    do {
      const page = await officer.client.get(
        `${RUNS}?state=${state}&service_date=${days.today}&page_size=100${token}`,
      );
      expect(page.status, page.text).toBe(200);
      const body = page.json() as { items: { id: string }[]; next_page_token: string | null };
      day.push(...body.items.map((each) => each.id));
      token = body.next_page_token === null ? '' : `&page_token=${body.next_page_token}`;
    } while (token !== '');
  }
  const unreceived: Lookup['unreceived'] = [];
  const open: Record<string, number> = {};
  const notRecovered: Lookup['notRecovered'] = [];
  for (const id of mine.runs.filter((each) => day.includes(each))) {
    const { run } = await staffReads(officer, id);
    const approval =
      (run as unknown as { approval?: { state: string; expired: boolean } | null }).approval ??
      null;
    if (approval?.state === 'APPROVED' && (run.receipt ?? null) === null) {
      unreceived.push({ run: id, expired: approval.expired });
    }
    if ((run.discrepancies_open_count ?? 0) > 0) open[id] = run.discrepancies_open_count ?? 0;
    for (const parcel of run.recall?.parcels ?? []) {
      if (parcel.outcome !== 'HELD') continue;
      const moment = (parcel as unknown as { recorded_at?: string | null }).recorded_at ?? null;
      notRecovered.push({ order: parcel.order_id, recorded: moment !== null });
    }
  }
  return { held, unreceived, open, notRecovered };
}

/** The four state gauges as the worker reads them (decision 6 of 22 December 2026; OBSERVABILITY_AND_RECOVERY.md section 4.3h), by state. */
type Gauges = Readonly<Record<DeliveryCaseState, DeliveryCaseReading>>;
async function gaugesOf(reader: DeliveryStateGauges): Promise<Gauges> {
  const read = await reader.read();
  const of = (state: DeliveryCaseState): DeliveryCaseReading => {
    const reading = read.find((each) => each.state === state);
    if (reading === undefined) throw new Error(`the gauges left ${state} out`);
    return reading;
  };
  return {
    HELD: of('HELD'),
    APPROVED_NOT_RECEIVED: of('APPROVED_NOT_RECEIVED'),
    REPORT_OPEN: of('REPORT_OPEN'),
    NOT_RECOVERED: of('NOT_RECOVERED'),
  };
}

/**
 * What a rehearsal added to the gauges: the difference from the reading taken before it arranged its cases. The gauges count the whole database, and the other rehearsals' cases stand in the same one, so the figures a
 * rehearsal asserts are its own.
 */
function addedTo(before: Gauges, now: Gauges) {
  const difference = (state: DeliveryCaseState) => ({
    count: now[state].count - before[state].count,
    withoutAge: now[state].withoutAge - before[state].withoutAge,
  });
  return {
    HELD: difference('HELD'),
    APPROVED_NOT_RECEIVED: difference('APPROVED_NOT_RECEIVED'),
    REPORT_OPEN: difference('REPORT_OPEN'),
    NOT_RECOVERED: difference('NOT_RECOVERED'),
  };
}

// ---- what the database holds -------------------------------------------------------------------------------------------------

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);
const count = async (text: string, values: unknown[] = []): Promise<number> =>
  Number((await rows<{ n: string }>(text, values))[0]?.n);

interface Problem {
  readonly code: string;
  readonly details?: { rule?: string; violations?: { rule: string }[] };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;
/** The rule a refusal names: its own, or the first of the blockers it lists. */
const ruleOf = (response: TestResponse): string | undefined =>
  problem(response).details?.rule ?? problem(response).details?.violations?.[0]?.rule;

/** The morning text of a parcel as the messages hold it: what became of it, as `observe()` reads it. */
const messagesOf = (order: string) =>
  rows<{
    state: string;
    outcome: string | null;
    provider_ref: string | null;
    sent_at: string | null;
  }>(
    `select m.state, m.outcome_class as outcome, m.provider_message_ref as provider_ref, m.sent_at::text as sent_at
       from recipient_notice n join outbox e on e.correlation_id = n.id::text join notification m on m.outbox_id = e.id
      where n.order_id = $1 order by m.created_at`,
    [order],
  );
const noticesOf = (order: string): Promise<number> =>
  count(`select count(*) as n from recipient_notice where order_id = $1`, [order]);
const textsOf = async (order: string): Promise<string[]> => {
  const phone =
    (
      await rows<{ phone: string }>(
        `select recipient ->> 'phone' as phone from "order" where id = $1`,
        [order],
      )
    )[0]?.phone ?? '';
  return sent.filter((each) => each.destination === phone).map((each) => each.text);
};
const eventsOf = (code: string, object: string): Promise<number> =>
  count(`select count(*) as n from audit_event where event_code = $1 and object_id = $2`, [
    code,
    object,
  ]);
const approvalsOf = (run: string) =>
  rows<{ id: string; state: string; ended_cause: string | null }>(
    `select id, state, ended_cause from delivery_run_approval where delivery_run_id = $1 order by approved_at, id`,
    [run],
  );
const commitmentsOf = (order: string) =>
  rows<{ sequence: number; committed_date: string; reason: string | null; superseded: boolean }>(
    `select sequence, committed_date::text, change_reason_code as reason, superseded_at is not null as superseded
       from delivery_commitment where order_id = $1 order by sequence`,
    [order],
  );
const runState = async (run: string): Promise<string | undefined> =>
  (await rows<{ state: string }>(`select state from delivery_run where id = $1`, [run]))[0]?.state;

/** Statements that change a fact the approval judged without the triggers that would end it: how a receipt meets an approval that is no longer true. */
async function silently(statements: readonly { text: string; values: unknown[] }[]): Promise<void> {
  await routes.admin.query('set session_replication_role = replica');
  try {
    for (const statement of statements) await routes.admin.query(statement.text, statement.values);
  } finally {
    await routes.admin.query('reset session_replication_role');
  }
}

/** A confirmed run of today with `count` parcels the recipient pays for, approved by the approver and read by the senior. */
async function approved(parcels = 1): Promise<Approved> {
  const ready = await loads.confirmedRun(
    Array.from({ length: parcels }, () => loads.parcel(recipientPays)),
  );
  return approvedLoad(ready, approver, senior);
}

const approveRoute = async (runId: string, actor: Actor = approver): Promise<TestResponse> => {
  const shown = await staffReads(actor, runId);
  return actor.client.post(
    `${RUNS}/${runId}/approve-load`,
    { review_token: shown.run.review_token ?? '' },
    { origin: OPS, headers: { 'If-Match': shown.etag, 'Idempotency-Key': randomUUID() } },
  );
};

describe('rehearsal 1: a text whose sending was interrupted (OBSERVABILITY_AND_RECOVERY.md section 4.3g, step 6)', () => {
  // Rehearsed incident: the lane asked the provider and could not write the answer down; the alert, the runbook's reads, the refusal to send again and the telephone call.
  it('is told by the alert of an uncertain text, is sent again by nobody, and stays failed with an unknown outcome until the recipient is phoned', async () => {
    await clear();
    const ready = await loads.releasedRun([loads.parcel(recipientPays)]);
    const [order = ''] = ready.orders;
    const history = [apiReading(0), workerReading(0)];

    // ARRANGEMENT. The day-end check decides the morning text; the lane asks the provider, which answers; the write that would say so is refused by the database, so the lane does not know.
    await task().run(noSignal);
    const broken: { mend?: () => Promise<void> } = {};
    whileAsked = async () => {
      broken.mend = (await routes.kit.admin.breakWrites('notification')).mend;
    };
    await deliver();
    await broken.mend?.();
    whileAsked = undefined;
    expect(await textsOf(order), 'the provider was asked once').toHaveLength(1);
    // Another pass while the lane that asked still holds the message: nothing is sent.
    await deliver();
    expect(await textsOf(order)).toHaveLength(1);
    // Time passes (the lease of the lane that asked ends: the administrator's clock, not a wait): the next pass finds a message whose outcome nobody knows.
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update notification set lease_expires_at = clock_timestamp() - interval '1 second'
          where id in (select m.id from recipient_notice n join outbox e on e.correlation_id = n.id::text join notification m on m.outbox_id = e.id where n.order_id = $1)`,
        [order],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    await deliver();
    expect(
      await textsOf(order),
      'a text whose answer nobody knows is not asked of the provider again when its lease ends',
    ).toHaveLength(1);

    // OBSERVED SIGNAL. The registry's own exposition, read by the rules: the alert for an uncertain text, and none for a failed or a sent one.
    history.push(apiReading(10), workerReading(10));
    expect(firing(history)).toEqual(['delivery_notice_outcome_uncertain SEV-3']);
    const [apiBefore, workerBefore, apiAfter, workerAfter] = history as [
      Scrape,
      Scrape,
      Scrape,
      Scrape,
    ];
    expect(apiBefore.at).toBeLessThan(apiAfter.at);
    expect(grew(workerBefore, workerAfter, 'notification_sends_total{result="UNCERTAIN"}')).toBe(1);
    expect(
      grew(workerBefore, workerAfter, 'notification_sends_total{result="SENT"}'),
      'a send that was not recorded is not counted as sent',
    ).toBe(0);
    expect(
      grew(
        workerBefore,
        workerAfter,
        'delivery_notices_total{channel="SMS",notice="MORNING_TEXT",stage="UNCERTAIN"}',
      ),
    ).toBe(1);
    const sendsSent = history.at(-1)?.samples.get('notification_sends_total{result="SENT"}') ?? 0;

    // PERSISTED RESULT. The message is final: failed, outcome unknown, no provider's reference, never marked sent.
    expect(await messagesOf(order)).toEqual([
      { state: 'FAILED', outcome: 'UNKNOWN', provider_ref: null, sent_at: null },
    ]);

    // RUNBOOK ACTION (diagnose, owner Ops Staff of the hub): the record and the message log tell the truth.
    const record = await officer.client.get(`${API}/orders/${order}/confirmation`);
    expect(record.status, record.text).toBe(200);
    expect((record.json() as { morning_notice?: { state: string } }).morning_notice?.state).toBe(
      'UNCERTAIN',
    );
    const log = await officer.client.get(
      `${API}/notifications?hub_id=${HUB_A}&state=FAILED&page_size=100`,
    );
    expect(log.status, log.text).toBe(200);
    const uncertain = (
      log.json() as {
        items: { message_kind: string; state: string; outcome_class: string | null }[];
      }
    ).items.filter(
      (entry) =>
        entry.message_kind === 'DELIVERY_MORNING_RECIPIENT' && entry.outcome_class === 'UNKNOWN',
    );
    expect(uncertain, 'the log shows it failed with the outcome unknown').toHaveLength(1);

    // RUNBOOK ACTION (contain): nothing sends it again. The officer's early send finds it decided and writes nothing; another check and another pass send nothing.
    const effects = async () => ({
      notices: await noticesOf(order),
      outbox: await count(`select count(*) as n from outbox`),
      notifications: await count(`select count(*) as n from notification`),
      texts: (await textsOf(order)).length,
    });
    const before = await effects();
    const early = await officer.client.post(
      `${API}/orders/${order}/pre-delivery-sms`,
      {},
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(early.status, early.text).toBe(200);
    await task().run(noSignal);
    await deliver();
    await deliver();
    expect(await effects(), 'no notice, envelope, message or text was added').toEqual(before);
    expect(before.texts).toBe(1);
    // RUNBOOK ACTION (recover): the recipient is told by telephone, from the message log. That is a person's step: there is no operation that resends, re-queues or replays an uncertain text, and none is called here.

    // FINAL CHECK. The message stays failed with its outcome unknown, nothing was sent for the parcel, and the alert clears once a quarter of an hour passes with no further uncertain text.
    expect(await messagesOf(order)).toEqual([
      { state: 'FAILED', outcome: 'UNKNOWN', provider_ref: null, sent_at: null },
    ]);
    history.push(apiReading(40), workerReading(40));
    expect(history.at(-1)?.samples.get('notification_sends_total{result="SENT"}') ?? 0).toBe(
      sendsSent,
    );
    expect(firing(history)).toEqual([]);
  }, 180_000);
});

describe('rehearsal 3: a conflicting receipt (section 4.3g, step 2)', () => {
  // Rehearsed incident: a receipt refused because the approval is no longer true, approved again, recorded on the rider's word, and the rider's own acknowledgement arriving after it.
  it('is refused, approved again, recorded once on the rider’s word, and the rider’s acknowledgement is told the receipt that stands', async () => {
    const load = await approved(2);
    const { ready } = load;
    const [first = '', second = ''] = ready.orders;
    const history = [apiReading(0)];

    // ARRANGEMENT. A fact the approval judged moves under it without a trigger to end it (the amount a recipient owes): the rider's receipt meets an approval that is no longer true.
    const amount = (order: string) => ({
      text: `update "order" set payer_allocation = jsonb_set(payer_allocation, '{recipient_minor}', to_jsonb((payer_allocation ->> 'recipient_minor')::int + 50)) where id = $1`,
      values: [order],
    });
    await silently([amount(first)]);
    const refused = await acknowledged(ready.rider, load);
    expect(refused.status, refused.text).toBe(409);

    // OBSERVED SIGNAL. The refusal is counted, and the rule for a refused receipt fires.
    history.push(apiReading(5));
    expect(grew(reading(history, 0), reading(history, -1), received('RIDER', 'REFUSED'))).toBe(1);
    expect(firing(history)).toEqual(['delivery_receipt_refused SEV-3']);

    // PERSISTED RESULT. The approval is ended and committed, the run is still a draft, nothing was received, and no cash was expected.
    expect((await approvalsOf(ready.run.id)).map((each) => each.state)).toEqual(['WITHDRAWN']);
    expect(await runState(ready.run.id)).toBe('DRAFT');
    expect(
      await count(`select count(*) as n from delivery_run_receipt where delivery_run_id = $1`, [
        ready.run.id,
      ]),
    ).toBe(0);
    expect(
      await count(`select count(*) as n from rider_cash_custody where delivery_run_id = $1`, [
        ready.run.id,
      ]),
    ).toBe(0);

    // RUNBOOK ACTION. The officer reads the run (a draft with no approved load), the cause is corrected (the amount is as it was), and the load is approved again under the fresh review token (step 1).
    const read = await staffReads(senior, ready.run.id);
    expect(read.run.state).toBe('DRAFT');
    expect(read.run.approved_load ?? null).toBeNull();
    await silently([
      {
        text: `update "order" set payer_allocation = jsonb_set(payer_allocation, '{recipient_minor}', to_jsonb((payer_allocation ->> 'recipient_minor')::int - 50)) where id = $1`,
        values: [first],
      },
    ]);
    const again = await approvedLoad(ready, approver, senior);
    expect(again.approval).not.toBe(load.approval);
    // The rider's phone has no connection: the officer records the receipt on the rider's own word, by telephone, for a connectivity loss (the one case the runbook allows).
    const key = randomUUID();
    const assisted = await recorded(approver, again, {}, { key });
    expect(assisted.status, assisted.text).toBe(200);
    const standing = (
      assisted.json() as { receipt: { id: string; method: string; parcel_count: number } }
    ).receipt;
    expect(standing).toMatchObject({ method: 'OPS_ASSISTED', parcel_count: 2 });
    const effects = await runEffectsOf(routes, ready.run.id);

    // THE CONFLICT. The rider's queued acknowledgement of the same approval arrives, and the officer's record is made again under a key of its own: each is told the receipt that stands.
    const riderLate = await acknowledged(ready.rider, again);
    expect(riderLate.status, riderLate.text).toBe(200);
    expect((riderLate.json() as { receipt: { id: string } }).receipt.id).toBe(standing.id);
    const officerAgain = await recorded(approver, again);
    expect(officerAgain.status, officerAgain.text).toBe(200);
    expect((officerAgain.json() as { receipt: { id: string } }).receipt.id).toBe(standing.id);

    // PERSISTED RESULT. One receipt, one approval consumed, the cash of each parcel expected once, one event of the receipt, and nothing written by the second and the third request but the officer's stored answer.
    const { 'all idempotency_record': kept, ...rest } = await runEffectsOf(routes, ready.run.id);
    const { 'all idempotency_record': earlier, ...unchanged } = effects;
    expect(rest, 'the conflicting requests wrote nothing of the run').toEqual(unchanged);
    expect(Number(kept)).toBe(Number(earlier) + 1);
    expect(
      await rows(`select id, state, method from delivery_run_receipt where delivery_run_id = $1`, [
        ready.run.id,
      ]),
    ).toEqual([{ id: standing.id, state: 'ACTIVE', method: 'OPS_ASSISTED' }]);
    expect((await approvalsOf(ready.run.id)).map((each) => each.state)).toEqual([
      'WITHDRAWN',
      'RECEIVED',
    ]);
    expect(await runState(ready.run.id)).toBe('DISPATCHED');
    expect(
      await rows(
        `select order_id, state from rider_cash_custody where delivery_run_id = $1 order by order_id`,
        [ready.run.id],
      ),
    ).toEqual([first, second].toSorted().map((order) => ({ order_id: order, state: 'EXPECTED' })));
    expect(
      await eventsOf('dispatch.run.dispatched', ready.run.id),
      'one event of the receipt',
    ).toBe(1);

    // FINAL CHECK AND DUPLICATE PREVENTION. The counters moved once for the receipt (the officer's), and not for the rider's acknowledgement or the second record; the refusal's alert has gone.
    history.push(apiReading(40));
    const afterRefusal = reading(history, 1);
    const final = reading(history, -1);
    expect(grew(afterRefusal, final, received('OPS_ASSISTED', 'RECEIVED'))).toBe(1);
    expect(grew(afterRefusal, final, received('RIDER', 'RECEIVED'))).toBe(0);
    expect(
      grew(
        afterRefusal,
        final,
        'delivery_run_assisted_receipts_total{confirmation="PHONE_CALL",reason="CONNECTIVITY_LOSS"}',
      ),
    ).toBe(1);
    expect(firing(history)).toEqual([]);
  }, 240_000);
});

describe('rehearsal 4: an unreconciled parcel (section 4.3g, step 3)', () => {
  // Rehearsed incident: a parcel missing at the receipt. The report is the alert, the resolution is the runbook's, and the parcel stays held and accountable whatever happens to the alert.
  it('is reported, resolved by the officer with an incident, and stays held, not available and accountable, when the alert has gone', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const load = await approved(3);
    const { ready } = load;
    const [kept1 = '', missing = '', kept2 = ''] = ready.orders;
    const history = [apiReading(0)];

    // ARRANGEMENT. The rider counts the load at the hub and finds a parcel missing: its report.
    const report = await reports(ready.rider, ready.run.id, {
      approval_id: load.approval,
      kind: 'MISSING',
      order_id: missing,
    });
    expect(report.status, report.text).toBe(201);

    // OBSERVED SIGNAL. The report is counted by its kind and its stage, and the alert fires; no recall was made, so the alert of a parcel not recovered does not.
    history.push(apiReading(5));
    expect(
      grew(
        reading(history, 0),
        reading(history, -1),
        'delivery_load_discrepancies_reported_total{kind="MISSING",stage="BEFORE_RECEIPT"}',
      ),
    ).toBe(1);
    expect(firing(history)).toEqual(['delivery_load_discrepancy_reported SEV-3']);

    // PERSISTED RESULT. The approval is ended, the report is open, no hold was made yet: a parcel under an open report is held out of every pool and run by the report itself.
    expect(await approvalsOf(ready.run.id)).toEqual([
      { id: load.approval, state: 'WITHDRAWN', ended_cause: 'LOAD_DISCREPANCY' },
    ]);
    const open = await rows<{ id: string; kind: string; state: string; order_id: string }>(
      `select id, kind, state, order_id from delivery_load_discrepancy where delivery_run_id = $1`,
      [ready.run.id],
    );
    expect(open).toEqual([
      expect.objectContaining({ kind: 'MISSING', state: 'OPEN', order_id: missing }),
    ]);
    expect(
      await count(`select count(*) as n from parcel_hold where order_id = $1`, [missing]),
    ).toBe(0);

    // RUNBOOK ACTION (diagnose): the run shows the report as the blocker `discrepancy_open`, and the load cannot be approved again beside it.
    const shown = await staffReads(senior, ready.run.id);
    const blockers = (shown.run as unknown as { blockers?: { rule: string }[] }).blockers ?? [];
    expect(blockers.map((each) => each.rule)).toContain('discrepancy_open');
    const blocked = await approveRoute(ready.run.id);
    expect(blocked.status, blocked.text).toBe(409);
    expect(ruleOf(blocked), blocked.text).toBe('discrepancy_open');
    const late = await acknowledged(ready.rider, load);
    expect(ruleOf(late), late.text).toBe('approval_not_live');

    // RUNBOOK ACTION (recover, owner Senior Ops): `resolveLoadDiscrepancy` with the resolution a missing parcel calls for, and its incident.
    const key = randomUUID();
    const resolution = {
      resolution: 'REMOVED_AND_HELD',
      incident_reference: 'INC-REHEARSAL-1',
      note: 'Searched the bay',
    };
    const resolved = await resolves(
      seniorApprover,
      ready.run.id,
      open[0]?.id ?? '',
      resolution,
      key,
    );
    expect(resolved.status, resolved.text).toBe(200);
    const repeated = await resolves(
      seniorApprover,
      ready.run.id,
      open[0]?.id ?? '',
      resolution,
      key,
    );
    expect(repeated.status, 'a retry under its key is told the first answer').toBe(200);

    // PERSISTED RESULT. The hold is the hub's, with its incident, not released; the order is neither delivered nor assigned nor cleared; its stop is taken off the load; and it is in no pool and on no run.
    const holds = await rows(
      `select kind, accountable_holder_type, accountable_holder_id, holder_basis, incident_reference, released_at from parcel_hold where order_id = $1`,
      [missing],
    );
    expect(holds).toEqual([
      {
        kind: 'MISSING',
        accountable_holder_type: 'HUB',
        accountable_holder_id: HUB_A,
        holder_basis: 'HUB_CUSTODY',
        incident_reference: 'INC-REHEARSAL-1',
        released_at: null,
      },
    ]);
    expect(
      (
        await rows<{ fulfilment_state: string }>(
          `select fulfilment_state from "order" where id = $1`,
          [missing],
        )
      )[0]?.fulfilment_state,
    ).toBe('READY_FOR_DISPATCH');
    expect(
      (
        await rows<{ state: string; reason: string }>(
          `select state, skip_snapshot ->> 'reason_code' as reason from delivery_stop where order_id = $1`,
          [missing],
        )
      )[0],
    ).toEqual({ state: 'SKIPPED', reason: 'LOAD_DISCREPANCY' });
    const pool = await officer.client.get(
      `${API}/ready-pool?service_date=${days.today}&page_size=100`,
    );
    expect(
      (pool.json() as { items: { order_id: string }[] }).items.map((each) => each.order_id),
    ).not.toContain(missing);
    const planned = await officer.client.post(
      RUNS,
      { order_ids: [missing], service_date: days.today },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(planned.status, planned.text).toBeGreaterThanOrEqual(400);
    expect(planned.status, planned.text).toBeLessThan(500);
    expect(ruleOf(planned), planned.text).toBe('held');
    // The holding area names it, as a physical hold and its next step, and who holds it. **Its age is not told**: the list's `age_days` comes from the recipient's contact hold, which a parcel held for being missing has not got (`held_since` is
    // null), so the runbook's reading of "how long" for a missing parcel is the hold's own recorded moment, read from the database (§4.3g, step 8 says so). Recorded here as found, for the Product Owner; not asserted as a rule.
    const listed = await area.listed(missing);
    expect(listed).toMatchObject({ category: 'PHYSICAL', next_step: 'RESOLVE_PHYSICAL_HOLD' });
    console.info(
      `a missing parcel held by the hub, as the holding area lists it: category ${listed?.category ?? '?'}, custody ${(listed as unknown as { custody?: string } | undefined)?.custody ?? '?'}, age_days ${String(listed?.age_days)}, held_since ${String(listed?.held_since)}`,
    );

    // FINAL CHECK. The blocker is gone; the corrected list is approved and received without the parcel, and the parcel has no cash expected and no assignment.
    const corrected = await approvedLoad(ready, approver, senior);
    const receipt = await acknowledged(ready.rider, corrected);
    expect(receipt.status, receipt.text).toBe(200);
    expect((receipt.json() as { receipt: { parcel_count: number } }).receipt.parcel_count).toBe(2);
    expect(
      await count(`select count(*) as n from rider_cash_custody where order_id = $1`, [missing]),
    ).toBe(0);
    expect(
      (
        await rows<{ order_id: string; fulfilment_state: string }>(
          `select id as order_id, fulfilment_state from "order" where id = any($1::uuid[]) order by id`,
          [[kept1, missing, kept2]],
        )
      )
        .filter((each) => each.fulfilment_state === 'ASSIGNED')
        .map((each) => each.order_id)
        .toSorted(),
    ).toEqual([kept1, kept2].toSorted());
    // THE ALERT CLEARS AND THE HOLD DOES NOT: a quarter of an hour on, nothing fires; the parcel is as it was, after the holding clock has looked at it.
    history.push(apiReading(40));
    expect(firing(history)).toEqual([]);
    await area.tick();
    expect(await area.listed(missing)).toMatchObject({
      category: 'PHYSICAL',
      next_step: 'RESOLVE_PHYSICAL_HOLD',
    });
    expect(
      await count(
        `select count(*) as n from parcel_hold where order_id = $1 and released_at is null`,
        [missing],
      ),
    ).toBe(1);
    // No operation releases a hold: the contract has none, so there is none to call, and the hold's row is untouched by every act above.
  }, 300_000);

  // Rehearsed incident: the same, after the receipt. A recall holds a parcel as not recovered, with the gap recorded for Senior Ops: the alert is SEV-2, and the parcel stays held, in the rider's account, with its cash expected.
  it('is held as not recovered by a recall after the receipt, with the rider accountable and its cash still expected, and a repeat of the recall records nothing', async () => {
    const load = await approved(2);
    const { ready } = load;
    const done = await acknowledged(ready.rider, load);
    expect(done.status, done.text).toBe(200);
    const [found = '', lost = ''] = ready.orders;
    const history = [apiReading(50)];

    // ARRANGEMENT AND RUNBOOK ACTION. The rider's load is recalled before its start: one parcel is verified back, one cannot be found, and Senior Ops holds it as not recovered with its incident and records the gap.
    const body = {
      verified: [{ order_id: found, reference: 'VER-REHEARSAL-1' }],
      held: [{ order_id: lost, incident_reference: 'INC-REHEARSAL-2' }],
      escalate: true,
    };
    const recalled = await recalls(seniorApprover, ready.run.id, body);
    expect(recalled.status, recalled.text).toBe(200);

    // OBSERVED SIGNAL. The recall, the parcel held as not recovered and the gap are counted; the alert of a parcel not recovered is SEV-2 and the alert of a recall is SEV-3.
    history.push(apiReading(55));
    expect(firing(history)).toEqual([
      'delivery_recall_opened SEV-3',
      'delivery_recall_parcel_unrecovered SEV-2',
    ]);

    // PERSISTED RESULT. The run is a draft again; the verified parcel returned; the lost parcel has a hold in the rider's name with its incident, is still assigned (not available), its stop is not recovered, and its cash is still expected.
    expect(await runState(ready.run.id)).toBe('DRAFT');
    expect(
      await rows(
        `select kind, accountable_holder_type, accountable_holder_id, incident_reference, released_at from parcel_hold where order_id = $1`,
        [lost],
      ),
    ).toEqual([
      {
        kind: 'MISSING',
        accountable_holder_type: 'RIDER',
        accountable_holder_id: ready.rider.id,
        incident_reference: 'INC-REHEARSAL-2',
        released_at: null,
      },
    ]);
    expect(
      (
        await rows<{ id: string; fulfilment_state: string }>(
          `select id, fulfilment_state from "order" where id = any($1::uuid[])`,
          [[found, lost]],
        )
      ).toSorted((a, b) => a.id.localeCompare(b.id)),
    ).toEqual(
      [
        { id: found, fulfilment_state: 'READY_FOR_DISPATCH' },
        { id: lost, fulfilment_state: 'ASSIGNED' },
      ].toSorted((a, b) => a.id.localeCompare(b.id)),
    );
    expect(
      (
        await rows<{ state: string; reason: string }>(
          `select state, skip_snapshot ->> 'reason_code' as reason from delivery_stop where order_id = $1`,
          [lost],
        )
      )[0],
    ).toEqual({ state: 'SKIPPED', reason: 'NOT_RECOVERED' });
    expect(
      (
        await rows<{ state: string }>(`select state from rider_cash_custody where order_id = $1`, [
          lost,
        ])
      )[0]?.state,
    ).toBe('EXPECTED');
    const listed = await area.listed(lost);
    expect(listed).toMatchObject({ category: 'PHYSICAL' });
    expect(
      (listed as unknown as { custody?: string } | undefined)?.custody,
      'the holding area names who holds it',
    ).toBeTruthy();

    // DUPLICATE PREVENTION. The same recall again records nothing and counts nothing.
    const effects = await runEffectsOf(routes, ready.run.id);
    const events = await eventsOf('dispatch.run.recalled', ready.run.id);
    const repeat = await recalls(seniorApprover, ready.run.id, body);
    expect(repeat.status, repeat.text).toBeLessThan(500);
    expect(await runEffectsOf(routes, ready.run.id)).toEqual(effects);
    expect(await eventsOf('dispatch.run.recalled', ready.run.id)).toBe(events);

    // FINAL CHECK. A quarter of an hour on the alerts have gone, and the parcel is still held, still the rider's to account for, and cannot be put on a run.
    history.push(apiReading(90));
    expect(firing(history)).toEqual([]);
    expect(
      await count(
        `select count(*) as n from parcel_hold where order_id = $1 and released_at is null`,
        [lost],
      ),
    ).toBe(1);
    const planned = await officer.client.post(
      RUNS,
      { order_ids: [lost], service_date: days.today },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(planned.status, planned.text).toBeGreaterThanOrEqual(400);
    expect(planned.status, planned.text).toBeLessThan(500);
  }, 300_000);
});

describe('rehearsal 5: a case that outlives its alert and its counters (section 4.3h)', () => {
  // Rehearsed incident: the alert has cleared and the process has restarted, so that no counter says anything, yet a parcel is held, a load was approved and never received, a report is open and a parcel is not recovered. The metrics cannot tell this from a quiet day: the
  // runbook's lookup, which is the officer's own reads, can, and each case leaves it only by the act that ends it. Nothing is read from a table to answer the lookup; the rows read at the end are the test's own observation.
  it('is found by the officer’s reads after the alert has cleared and the process has restarted, and leaves the lookup only by its own act', async () => {
    // The worker's gauges read the whole database: what the other rehearsals left standing is the baseline, taken before this one makes anything, and this one's cases are what is added to it.
    const reader = new DeliveryStateGauges({ database: work.service, clock });
    const before = await gaugesOf(reader);
    const waiting = await approved(1);
    const reported = await approved(2);
    const recalled = await approved(2);
    const aside = await loads.releasedRun([loads.parcel(recipientPays)]);
    const [heldOrder = ''] = aside.orders;
    const [, missingOrder = ''] = reported.ready.orders;
    const [foundOrder = '', lostOrder = ''] = recalled.ready.orders;
    const mine = {
      orders: [heldOrder, missingOrder, lostOrder],
      runs: [waiting.ready.run.id, reported.ready.run.id, recalled.ready.run.id],
    };
    const history = [apiReading(100)];

    // ARRANGEMENT. A parcel nobody could reach for two days; a load approved and never received; a report against a load left open; a load recalled with one parcel held as not recovered.
    await area.unreachedTwoDays(heldOrder);
    const report = await reports(reported.ready.rider, reported.ready.run.id, {
      approval_id: reported.approval,
      kind: 'MISSING',
      order_id: missingOrder,
    });
    expect(report.status, report.text).toBe(201);
    const received = await acknowledged(recalled.ready.rider, recalled);
    expect(received.status, received.text).toBe(200);
    const recall = await recalls(seniorApprover, recalled.ready.run.id, {
      verified: [{ order_id: foundOrder, reference: 'VER-REHEARSAL-5' }],
      held: [{ order_id: lostOrder, incident_reference: 'INC-REHEARSAL-5' }],
      escalate: true,
    });
    expect(recall.status, recall.text).toBe(200);

    // OBSERVED SIGNAL. Events were counted and the alerts fired: a report, a recall and a parcel not recovered. Nothing was counted for the hold, for the load that stands unreceived, or for how long any of them has stood.
    history.push(apiReading(105));
    expect(firing(history)).toEqual([
      'delivery_load_discrepancy_reported SEV-3',
      'delivery_recall_opened SEV-3',
      'delivery_recall_parcel_unrecovered SEV-2',
    ]);
    expect(reading(history, -1).samples.get(HELD_AS_NOT_RECOVERED)).toBeGreaterThanOrEqual(1);

    // THE LOOKUP (the runbook's, read as an officer reads it): each of the four states, found by the reads of the section and by nothing else.
    const first = await lookup(mine);
    const contact = first.held.find((each) => each.order === heldOrder);
    const lost = first.held.find((each) => each.order === lostOrder);
    expect(
      first.held,
      'the hold, the parcel under an open report and the parcel not recovered, and no other of the four',
    ).toHaveLength(3);
    expect(contact?.category).not.toBe('PHYSICAL');
    expect(contact?.age, 'a contact hold is told its age').toBeGreaterThanOrEqual(1);
    expect(lost, 'a parcel held as not recovered is a physical hold with no age').toMatchObject({
      category: 'PHYSICAL',
      age: null,
    });
    expect(lost?.custody, 'who holds it is told').toBe('RIDER');
    expect(
      first.held.find((each) => each.order === missingOrder),
      'a parcel under an open report is listed too, in the custody of the report, with no age',
    ).toMatchObject({ category: 'PHYSICAL', age: null, custody: 'UNDER_REPORT' });
    expect(first.unreceived).toEqual([{ run: waiting.ready.run.id, expired: false }]);
    expect(first.open).toEqual({ [reported.ready.run.id]: 1 });
    expect(first.notRecovered).toEqual([{ order: lostOrder, recorded: true }]);

    // THE GAUGES (decision 6 of 22 December 2026): the worker reads the same four cases as numbers, from the database. Each state counts the cases of the lookup and no other, and a parcel that has no day it was held since (a
    // physical hold, a parcel under a report) is counted apart as a case that cannot be dated and never as a case of age zero.
    const seen = await gaugesOf(reader);
    expect(addedTo(before, seen)).toEqual({
      HELD: { count: 3, withoutAge: 2 },
      APPROVED_NOT_RECEIVED: { count: 1, withoutAge: 0 },
      REPORT_OPEN: { count: 1, withoutAge: 0 },
      NOT_RECOVERED: { count: 1, withoutAge: 0 },
    });
    expect(
      addedTo(before, seen),
      'the gauges say what the officer’s lookup finds, state by state',
    ).toEqual({
      HELD: {
        count: first.held.length,
        withoutAge: first.held.filter((each) => each.age === null).length,
      },
      APPROVED_NOT_RECEIVED: { count: first.unreceived.length, withoutAge: 0 },
      REPORT_OPEN: {
        count: Object.values(first.open).reduce((sum, each) => sum + each, 0),
        withoutAge: 0,
      },
      NOT_RECOVERED: { count: first.notRecovered.length, withoutAge: 0 },
    });
    // The contact hold has a day it was held since (its calls began two days ago), so the oldest of the held parcels has an age, and it is not less than a day.
    expect(seen.HELD.oldestAgeSeconds ?? 0).toBeGreaterThanOrEqual(24 * 3600);
    expect(Number.isInteger(seen.HELD.oldestAgeSeconds)).toBe(true);

    // THE ALERT HAS GONE: half an hour on, nothing fires; and the process has restarted: a new registry starts every counter at zero, which an alert cannot tell from a quiet day.
    history.push(apiReading(140));
    expect(firing(history)).toEqual([]);
    const restarted = [restartedReading(141), restartedReading(142)];
    expect(firing(restarted)).toEqual([]);
    expect(
      restarted[0]?.samples.get(HELD_AS_NOT_RECOVERED),
      'a restarted process reads zero for a parcel that is still not recovered',
    ).toBe(0);
    // A restarted worker looks at the holding area again from the place the database keeps for it: it fails nowhere and moves, returns or releases nothing.
    const worker = buildService(routes.database, { poolMax: 2, login: WORKER_RUNTIME_ROLE });
    try {
      const again = new DeliveryDayEnd({ database: worker.service, clock });
      for (let round = 0; round < 100; round += 1) {
        const page = await again.runHoldClock();
        expect(page.failed).toBe(0);
        if (!page.more) break;
      }
      // The gauges of that restarted worker, over a pool of its own that has read nothing before, count the same four cases: nothing of a case was kept by the process that read them before, and the oldest has only grown.
      const restartedGauges = await gaugesOf(
        new DeliveryStateGauges({ database: worker.service, clock }),
      );
      expect(addedTo(before, restartedGauges)).toEqual(addedTo(before, seen));
      expect(restartedGauges.HELD.oldestAgeSeconds ?? 0).toBeGreaterThanOrEqual(
        seen.HELD.oldestAgeSeconds ?? 0,
      );
    } finally {
      await worker.close();
    }
    // The same four cases, found by the same reads. (An answer that is not a `200` is **unavailable**, never an empty list: a reader without the authority is refused and is told so.)
    expect(await lookup(mine)).toEqual(first);
    const refused = await aside.rider.client.get(`${API}/held-parcels?page_size=10`);
    expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
    expect(refused.status, refused.text).toBeLessThan(500);

    // RESOLUTION, case by case, each by the act that ends it and by no clock. The load is received: it leaves the unreceived.
    const done = await acknowledged(waiting.ready.rider, waiting);
    expect(done.status, done.text).toBe(200);
    const afterReceipt = await lookup(mine);
    expect(afterReceipt.unreceived).toEqual([]);
    expect({ ...afterReceipt, unreceived: first.unreceived }).toEqual(first);
    // The load that was approved and never received is no longer counted, and no other state moved.
    expect(addedTo(before, await gaugesOf(reader))).toEqual({
      HELD: { count: 3, withoutAge: 2 },
      APPROVED_NOT_RECEIVED: { count: 0, withoutAge: 0 },
      REPORT_OPEN: { count: 1, withoutAge: 0 },
      NOT_RECOVERED: { count: 1, withoutAge: 0 },
    });
    // The hold ends by its own rule, a call that agrees the day: it leaves the holding area.
    const confirmed = await area.call(officer, heldOrder, { outcome: 'confirmed' });
    expect(confirmed.status, confirmed.text).toBe(201);
    expect((await lookup(mine)).held.map((each) => each.order)).toEqual(
      [lostOrder, missingOrder].toSorted(),
    );
    // The held parcel that a call agreed leaves the count, and the two that are held by a report and by a recall stay: both are physical, with no day to date them by.
    expect(addedTo(before, await gaugesOf(reader))).toEqual({
      HELD: { count: 2, withoutAge: 2 },
      APPROVED_NOT_RECEIVED: { count: 0, withoutAge: 0 },
      REPORT_OPEN: { count: 1, withoutAge: 0 },
      NOT_RECOVERED: { count: 1, withoutAge: 0 },
    });
    // The report is resolved: it leaves the open reports, and the parcel it named **does not vanish**, it is held by the hub as missing, so that the case is found in the list of held parcels from then on.
    const opened = (await staffReads(senior, reported.ready.run.id)).run.discrepancies?.find(
      (each) => each.state === 'OPEN',
    );
    const resolved = await resolves(seniorApprover, reported.ready.run.id, opened?.id ?? '', {
      resolution: 'REMOVED_AND_HELD',
      incident_reference: 'INC-REHEARSAL-5B',
      note: 'Searched the bay',
    });
    expect(resolved.status, resolved.text).toBe(200);
    const last = await lookup(mine);
    expect(last.open).toEqual({});
    expect(last.unreceived).toEqual([]);
    expect(last.held.map((each) => each.order).toSorted()).toEqual(
      [lostOrder, missingOrder].toSorted(),
    );
    expect(last.held.every((each) => each.category === 'PHYSICAL' && each.age === null)).toBe(true);
    expect(
      last.held.find((each) => each.order === missingOrder)?.custody,
      'the parcel moved from the report to the hub, and did not vanish',
    ).toBe('HUB');

    // FINAL CHECK. Two parcels are still held, accountable and not released, and **no operation ends either**: they stay in the lookup until the owner decides how a found parcel is recorded.
    expect(
      await count(
        `select count(*) as n from parcel_hold where order_id = any($1::uuid[]) and released_at is null`,
        [[missingOrder, lostOrder]],
      ),
    ).toBe(2);
    expect(
      await count(
        `select count(*) as n from parcel_hold where order_id = any($1::uuid[]) and released_at is not null`,
        [[missingOrder, lostOrder]],
      ),
    ).toBe(0);
    // And the gauges say the same of the state that remains: the report left the open reports, the parcel it named is now held as not recovered beside the first, and the two stay counted until the act that ends them, which no operation is.
    expect(addedTo(before, await gaugesOf(reader))).toEqual({
      HELD: { count: 2, withoutAge: 2 },
      APPROVED_NOT_RECEIVED: { count: 0, withoutAge: 0 },
      REPORT_OPEN: { count: 0, withoutAge: 0 },
      NOT_RECOVERED: { count: 2, withoutAge: 0 },
    });
  }, 300_000);
});

describe('rehearsal 2: an expiry the lane has not made (section 4.3g, step 4)', () => {
  // Rehearsed incident, last of the file because it moves the hub's cutoff: the day has ended and the lane has not looked. The approval and the receipt refuse by themselves; the lane's silence is an alert; the next check does the work once.
  it('is refused by the day while the draft stands, is told by the lane’s silence, and is expired once by the next check and not again', async () => {
    await clear();
    await setDayEnd('23:59');
    const load = await approved(2);
    const { ready } = load;
    const other = await loads.confirmedRun([loads.parcel(recipientPays)]);
    const parcels = [...ready.orders, ...other.orders];
    const history = [apiReading(0), workerReading(0)];
    try {
      // ARRANGEMENT. The hub's cutoff passes (the setting, as its owner would move it; nothing waits) and the lane does not look: no check is made.
      await setDayEnd('00:00');
      const receipt = await acknowledged(ready.rider, load);
      expect(receipt.status, receipt.text).toBeGreaterThanOrEqual(400);
      expect(receipt.status, receipt.text).toBeLessThan(500);
      const approval = await approveRoute(other.run.id);
      expect(approval.status, approval.text).toBeGreaterThanOrEqual(400);
      expect(approval.status, approval.text).toBeLessThan(500);

      // OBSERVED SIGNAL. The refusals are counted, the receipt's is an alert; half an hour of the lane's silence, beside a worker that is alive, is the alert of a lane that missed its checks (SEV-2).
      history.push(apiReading(5), workerReading(5));
      expect(grew(reading(history, 0), reading(history, -2), received('RIDER', 'REFUSED'))).toBe(1);
      expect(
        grew(
          reading(history, 0),
          reading(history, -2),
          'delivery_run_approval_refusals_total{check="day"}',
        ),
      ).toBe(1);
      expect(firing(history)).toEqual(['delivery_receipt_refused SEV-3']);
      history.push(apiReading(35), workerReading(35));
      expect(firing(history)).toEqual(['delivery_day_end_checks_missed SEV-2']);

      // PERSISTED RESULT. Nothing expired: both runs are drafts, the approval the receipt met is ended by the day, no receipt, no event of an expiry, and the parcels are still promised for today.
      expect(await runState(ready.run.id)).toBe('DRAFT');
      expect(await runState(other.run.id)).toBe('DRAFT');
      expect(await approvalsOf(ready.run.id)).toEqual([
        { id: load.approval, state: 'WITHDRAWN', ended_cause: 'DAY_ENDED' },
      ]);
      expect(
        await count(`select count(*) as n from delivery_run_receipt where delivery_run_id = $1`, [
          ready.run.id,
        ]),
      ).toBe(0);
      for (const run of [ready.run.id, other.run.id])
        expect(await eventsOf('dispatch.run.expired', run)).toBe(0);
      for (const order of parcels) {
        expect((await commitmentsOf(order)).map((each) => each.committed_date)).toEqual([
          days.today,
        ]);
      }

      // RUNBOOK ACTION. Nothing is approved or received for a day that has ended, and no draft is moved by hand: the retry of the receipt is refused again and writes nothing; the lane's next check is let run.
      const effects = await runEffectsOf(routes, ready.run.id);
      const retried = await acknowledged(ready.rider, load);
      expect(retried.status, retried.text).toBeGreaterThanOrEqual(400);
      expect(retried.status, retried.text).toBeLessThan(500);
      const { 'all idempotency_record': ignored, ...stillSo } = await runEffectsOf(
        routes,
        ready.run.id,
      );
      const { 'all idempotency_record': before, ...theSame } = effects;
      expect(stillSo).toEqual(theSame);
      expect(ignored).toBe(before);
      await task().run(noSignal);
      history.push(apiReading(40), workerReading(40));

      // PERSISTED RESULT AND FINAL CHECK. The drafts are cancelled by the system, once, each parcel moved to the next operating day with Melarc's delay as the reason and the call reset, one event for each run.
      const tomorrow = nextOperatingDay(days.today);
      for (const run of [ready.run.id, other.run.id]) {
        expect(await runState(run)).toBe('CANCELLED');
        expect(await eventsOf('dispatch.run.expired', run)).toBe(1);
      }
      for (const order of parcels) {
        expect(await commitmentsOf(order)).toEqual([
          { sequence: 1, committed_date: days.today, reason: null, superseded: true },
          { sequence: 2, committed_date: tomorrow, reason: 'MELARC_DELAY', superseded: false },
        ]);
      }
      const worker = (minutes: number) =>
        history
          .filter((each) => each.instance === 'worker-1')
          .find((each) => each.at === minutes * MINUTE) ?? failing('the worker was not read then');
      expect(grew(worker(35), worker(40), 'delivery_day_end_expired_total')).toBeGreaterThanOrEqual(
        2,
      );
      expect(grew(worker(35), worker(40), 'delivery_day_end_rolled_total')).toBeGreaterThanOrEqual(
        3,
      );
      expect(
        grew(worker(35), worker(40), 'delivery_day_end_runs_total{outcome="CHECKED"}'),
      ).toBeGreaterThanOrEqual(1);
      // The alert of the silence is gone with the check.
      expect(firing(history)).toEqual([]);

      // DUPLICATE PREVENTION. A second check does nothing: no run expired, no parcel moved, no event.
      await task().run(noSignal);
      history.push(apiReading(55), workerReading(55));
      expect(grew(worker(40), worker(55), 'delivery_day_end_expired_total')).toBe(0);
      expect(grew(worker(40), worker(55), 'delivery_day_end_rolled_total')).toBe(0);
      for (const run of [ready.run.id, other.run.id])
        expect(await eventsOf('dispatch.run.expired', run)).toBe(1);
      for (const order of parcels) expect(await commitmentsOf(order)).toHaveLength(2);
      expect(firing(history)).toEqual([]);
    } finally {
      await setDayEnd('23:59');
    }
  }, 300_000);
});
