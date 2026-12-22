import { sql } from 'drizzle-orm';
import type { Logger } from 'pino';

import { randomUUIDv7 } from '../../auth/crypto/uuid-v7.js';
import type { Clock } from '../../auth/ports/clock.port.js';
import type { Metrics } from '../../auth/ports/metrics.port.js';
import type { DatabaseService } from '../../database/database.service.js';
import type { SecurityContext } from '../../database/transaction-context.js';
import type { DayEndPart, DayEndPartOutcome } from '../../metrics/delivery-signals-vocabulary.js';
import type { GaugeReading } from '../../metrics/exposition.js';
import { countNoticeDecided } from '../../notifications/notice-signals.js';
import { DELIVERY_WORKER_PRINCIPAL_ID } from '../delivery-parameters.js';
import type { PeriodicTask } from '../worker/delivery-worker.js';

/**
 * The day-end lane (SLICE-002, task C5; D-02-38, D-02-42; R3 section 3.7; X42, X44, X110): the third periodic lane of the delivery worker process, under its own `delivery_day_end` capability.
 * **An undispatched draft whose operating day has ended does not carry on**: its live approval is withdrawn, the reports it holds go to Senior Ops, its stops are released (a parcel under an
 * incident keeps its claim), it is cancelled with the system's own reason, and its ordinary parcels go to the next day their destination is served by a revision of their promise that keeps the
 * original and is attributed to Melarc. **It never touches a dispatched run, a future draft or a received load, creates a Return, a fee or a penalty, or tells anyone.** A delayed lane changes
 * nothing that matters: the approval and the receipt refuse past the end of the day by themselves (D-02-38).
 *
 * **Everything it does is one database function** (`melarc.expire_delivery_drafts`, migration 0217): the capability role holds the `EXECUTE` of that function and no privilege on any table. This
 * file opens the context, calls the function in a transaction of its own and keeps the figures. The end of a hub's day is **its setting** (`delivery_operating_day_end`): a hub that has set none
 * is not judged, the function returns it, and the lane says so (no midnight is invented).
 *
 * **Then the holding area's clock** (SLICE-002, task B9; `melarc.hold_clock_run`, migrations 0226 and 0229): held parcels are moved to the next day's call, their sender's notices decided and their senior review
 * placed, a bounded page at a time, each parcel on its own. **Where a check stopped is kept in the database**, so every held parcel is reached however many there are: the next check, this worker's or another's,
 * goes on from there, tries again what another writer held, and starts over when it has reached the end. One check runs at a time.
 *
 * **Then the recipient's texts before delivery** (task B8; `melarc.send_recipient_notices`, migrations 0232 to 0236): the morning SMS of each hub whose own time has come, for today's draft runs, and the heads-up of the
 * zones management enabled, one notice and one envelope each, for the notification lane to send. A check looks at a bounded page of parcels, whether or not a text is decided for them, and its place is kept in the
 * database, so that parcels that cannot be told never keep the ones behind them waiting. Its failure is counted and logged and never stops the other acts. **A hub with no time, switch or usable value is told and
 * sends nothing** (no time of day is invented).
 *
 * **The three parts take turns.** A run takes the texts, the drafts and the clock in order (the texts first), none of them starting once three quarters of the run's budget are spent; a part that got no time goes
 * first in the next run, so that a slow or busy one never starves another.
 *
 * **The cadence is configuration** (`DELIVERY_DAY_END_INTERVAL_MINUTES`, required, no default in code). A check that fails is counted and raised for the worker's loop to log and to try again at
 * the next interval; a run that fails inside a check is counted and left whole.
 */

/** The most runs one check expires: a bound on the work and the time one check holds locks for, not a product value. A backlog is cleared in rounds. */
export const DAY_END_BATCH_SIZE = 50;
/** The most rounds one run of the task takes, so that a backlog that keeps coming cannot hold the lane for ever; the rest is left to the next check. */
export const MAX_DAY_END_ROUNDS = 10;
/** The longest one run of the task may take: the budget its transactions run under, inside the worker's. */
export const DAY_END_RUN_BUDGET_MS = 60_000;

export interface DeliveryDayEndOptions {
  /** The database the worker connects through, as `melarc_worker_runtime`: the `delivery_day_end` capability is opened over it. */
  readonly database: Pick<DatabaseService, 'transactionWithContext'>;
  /** The time of the correlation identifiers it makes (UUIDv7). What has ended is judged on the database's clock. */
  readonly clock: Pick<Clock, 'now'>;
  /** The most runs one transaction expires (one to two hundred). */
  readonly batchSize?: number;
  /** The most parcels one check of the recipient's texts looks at (one to five hundred). */
  readonly noticeBatchSize?: number;
}

/** The most parcels one check of the recipient's texts looks at, whether or not a text is decided for them; the next check goes on from there. */
export const RECIPIENT_NOTICE_BATCH_SIZE = 200;
/** The most pages of the recipient's texts one run takes, and the share of the run's budget after which it starts no further page. */
export const MAX_RECIPIENT_NOTICE_ROUNDS = 10;
export const RECIPIENT_NOTICE_BUDGET_SHARE = 0.25;

/** What one check of the recipient's texts decided, and the hubs it could not judge (a missing value, or one that is not usable). */
export interface RecipientNoticeReport {
  readonly morning: number;
  readonly headsUp: number;
  readonly failed: number;
  /** More of this cycle is left: run again. */
  readonly more: boolean;
  /** Another worker's check holds the place: there is nothing to do here. */
  readonly busy: boolean;
  readonly unconfiguredHubs: readonly string[];
  readonly invalidHubs: readonly string[];
  /** Zones with a parcel waiting for a heads-up that nobody has set a value for: not the same as one turned off. */
  readonly unsetZones: readonly string[];
}

/** What the latest check of the recipient's texts could not judge, as the lane keeps it for the metrics endpoint: hubs with no morning time or no heads-up switch, hubs with a value that is not usable, and zones with no value while a parcel waits. */
export interface RecipientTextsUnjudged {
  readonly hubNotSet: number;
  readonly hubUnusable: number;
  readonly zoneNotSet: number;
}

/** The gauge of what the recipient's texts could not judge (`delivery_recipient_texts_unjudged{cause}`), one reading for each cause: read when the worker's private metrics endpoint is read. */
export function textsUnjudgedGauges(figures: RecipientTextsUnjudged): GaugeReading[] {
  return [
    {
      name: 'delivery_recipient_texts_unjudged',
      labels: { cause: 'HUB_NOT_SET' },
      value: figures.hubNotSet,
    },
    {
      name: 'delivery_recipient_texts_unjudged',
      labels: { cause: 'HUB_UNUSABLE' },
      value: figures.hubUnusable,
    },
    {
      name: 'delivery_recipient_texts_unjudged',
      labels: { cause: 'ZONE_NOT_SET' },
      value: figures.zoneNotSet,
    },
  ];
}

interface NoticeRow {
  readonly out_morning: number;
  readonly out_heads_up: number;
  readonly out_failed: number;
  readonly out_more: boolean;
  readonly out_busy: boolean;
  readonly out_unconfigured_hubs: readonly string[] | null;
  readonly out_invalid_hubs: readonly string[] | null;
  readonly out_unset_zones: readonly string[] | null;
}

/** What one transaction did. `more` says the check was full, so that there may be more waiting: run again. */
export interface DayEndReport {
  readonly expired: number;
  readonly rolled: number;
  readonly kept: number;
  readonly failed: number;
  readonly more: boolean;
  /** The hubs with a draft of a day not after today whose end of day is unset or unusable. */
  readonly unjudgedHubs: readonly string[];
}

interface FunctionRow {
  readonly out_expired: number;
  readonly out_rolled: number;
  readonly out_kept: number;
  readonly out_failed: number;
  readonly out_more: boolean;
  readonly out_unjudged_hubs: readonly string[] | null;
}

/** The most held parcels one transaction of the holding area's clock takes, and the most pages one check takes. */
export const HOLD_CLOCK_BATCH_SIZE = 100;
export const MAX_HOLD_CLOCK_ROUNDS = 20;
/** The part of the run's budget after which the clock starts no further page, and no part of a run starts at all: the rest is the next check's, so that a long backlog is never a failed check. */
export const HOLD_CLOCK_BUDGET_SHARE = 0.75;
/** The share of a run after which the drafts start no further check, so that the holding clock has its time in the same run. */
export const DRAFT_BUDGET_SHARE = 0.5;

/** What one page of the holding area's clock did. */
export interface HoldClockReport {
  readonly checked: number;
  readonly requeued: number;
  readonly notices: number;
  readonly reviews: number;
  readonly failed: number;
  readonly unjudged: number;
  /** More of this cycle is left: run again. */
  readonly more: boolean;
  /** Another worker's check holds the place: there is nothing to do here. */
  readonly busy: boolean;
  /** The hubs that hold parcels the clock cannot judge for want of their hold settings. */
  readonly unjudgedHubs: readonly string[];
}

interface HoldRow {
  readonly out_checked: number;
  readonly out_requeued: number;
  readonly out_notices: number;
  readonly out_reviews: number;
  readonly out_failed: number;
  readonly out_unjudged: number;
  readonly out_more: boolean;
  readonly out_busy: boolean;
  readonly out_unjudged_hubs: readonly string[] | null;
}

export class DeliveryDayEnd {
  readonly #database: Pick<DatabaseService, 'transactionWithContext'>;
  readonly #clock: Pick<Clock, 'now'>;
  readonly #batchSize: number;
  readonly #noticeBatchSize: number;
  #unjudgedHubs: number | undefined;
  #textsUnjudged: RecipientTextsUnjudged | undefined;

  constructor(options: DeliveryDayEndOptions) {
    const batchSize = options.batchSize ?? DAY_END_BATCH_SIZE;
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 200) {
      throw new RangeError('A day-end batch is a whole number of runs, from one to two hundred.');
    }
    const noticeBatchSize = options.noticeBatchSize ?? RECIPIENT_NOTICE_BATCH_SIZE;
    if (!Number.isInteger(noticeBatchSize) || noticeBatchSize < 1 || noticeBatchSize > 500) {
      throw new RangeError('A check of the texts looks at one to five hundred parcels, whole.');
    }
    this.#database = options.database;
    this.#clock = options.clock;
    this.#batchSize = batchSize;
    this.#noticeBatchSize = noticeBatchSize;
  }

  /**
   * How many hubs the latest check could not judge; `undefined` until a check has run to its end, so that a lane that has not looked yet is not read as one that looked and found nothing. Kept in
   * the process's memory: it is the worker's health, read when the metrics endpoint is read.
   */
  get unjudgedHubs(): number | undefined {
    return this.#unjudgedHubs;
  }

  /**
   * What the latest check of the recipient's texts could not judge (`delivery_recipient_texts_unjudged`); `undefined` until a check has looked, so that a lane that has not looked yet is not read as one that looked and found
   * nothing. Kept in the process's memory, like the figure above.
   */
  get textsUnjudged(): RecipientTextsUnjudged | undefined {
    return this.#textsUnjudged;
  }

  /** One transaction of the lane: the function expires up to a batch of runs and answers what it did. */
  async runOnce(): Promise<DayEndReport> {
    const context: SecurityContext = {
      principalType: 'SYSTEM',
      principalId: DELIVERY_WORKER_PRINCIPAL_ID,
      surface: 'SYSTEM',
      taskCapability: 'delivery_day_end',
      correlationId: randomUUIDv7(this.#clock),
    };
    const answer = await this.#database.transactionWithContext(context, async (tx) => {
      const result = await tx.execute(
        sql`select out_expired, out_rolled, out_kept, out_failed, out_more, out_unjudged_hubs::text[] as out_unjudged_hubs
              from melarc.expire_delivery_drafts(${this.#batchSize}::integer)`,
      );
      return result.rows[0] as unknown as FunctionRow | undefined;
    });
    if (answer === undefined) throw new Error('The day-end lane gave no answer');
    return {
      expired: answer.out_expired,
      rolled: answer.out_rolled,
      kept: answer.out_kept,
      failed: answer.out_failed,
      more: answer.out_more,
      unjudgedHubs: answer.out_unjudged_hubs ?? [],
    };
  }

  /** One page of the holding area's clock, in a transaction of its own; where it starts is kept in the database. */
  async runHoldClock(): Promise<HoldClockReport> {
    const context: SecurityContext = {
      principalType: 'SYSTEM',
      principalId: DELIVERY_WORKER_PRINCIPAL_ID,
      surface: 'SYSTEM',
      taskCapability: 'delivery_day_end',
      correlationId: randomUUIDv7(this.#clock),
    };
    const answer = await this.#database.transactionWithContext(context, async (tx) => {
      const result = await tx.execute(
        sql`select out_checked, out_requeued, out_notices, out_reviews, out_failed, out_unjudged, out_more, out_busy, out_unjudged_hubs::text[] as out_unjudged_hubs
              from melarc.hold_clock_run(${HOLD_CLOCK_BATCH_SIZE}::integer)`,
      );
      return result.rows[0] as unknown as HoldRow | undefined;
    });
    if (answer === undefined) throw new Error('The holding area clock gave no answer');
    return {
      checked: answer.out_checked,
      requeued: answer.out_requeued,
      notices: answer.out_notices,
      reviews: answer.out_reviews,
      failed: answer.out_failed,
      unjudged: answer.out_unjudged,
      more: answer.out_more,
      busy: answer.out_busy,
      unjudgedHubs: answer.out_unjudged_hubs ?? [],
    };
  }

  /** One check of the recipient's texts, in a transaction of its own: what it decides is written with its envelope, or not at all. */
  async runRecipientNotices(): Promise<RecipientNoticeReport> {
    const context: SecurityContext = {
      principalType: 'SYSTEM',
      principalId: DELIVERY_WORKER_PRINCIPAL_ID,
      surface: 'SYSTEM',
      taskCapability: 'delivery_day_end',
      correlationId: randomUUIDv7(this.#clock),
    };
    const answer = await this.#database.transactionWithContext(context, async (tx) => {
      const result = await tx.execute(
        sql`select out_morning, out_heads_up, out_failed, out_more, out_busy, out_unconfigured_hubs::text[] as out_unconfigured_hubs, out_invalid_hubs::text[] as out_invalid_hubs, out_unset_zones::text[] as out_unset_zones
              from melarc.send_recipient_notices(${this.#noticeBatchSize}::integer)`,
      );
      return result.rows[0] as unknown as NoticeRow | undefined;
    });
    if (answer === undefined) throw new Error('The recipient notices gave no answer');
    return {
      morning: answer.out_morning,
      headsUp: answer.out_heads_up,
      failed: answer.out_failed,
      more: answer.out_more,
      busy: answer.out_busy,
      unconfiguredHubs: answer.out_unconfigured_hubs ?? [],
      invalidHubs: answer.out_invalid_hubs ?? [],
      unsetZones: answer.out_unset_zones ?? [],
    };
  }

  /** Keeps the figure of a check that ran to its end. */
  recordUnjudged(count: number): void {
    this.#unjudgedHubs = count;
  }

  /** Keeps what a check of the recipient's texts that looked could not judge. */
  recordTextsUnjudged(figures: RecipientTextsUnjudged): void {
    this.#textsUnjudged = figures;
  }
}

/** The three parts of a run of the lane, taken in turn. */
type Part = 'notices' | 'drafts' | 'clock';

/** The label each part counts under (`delivery_day_end_parts_total{part}`). */
const PART_LABEL: Readonly<Record<Part, DayEndPart>> = {
  notices: 'NOTICES',
  drafts: 'DRAFTS',
  clock: 'CLOCK',
};

export interface DeliveryDayEndTaskOptions {
  readonly lane: Pick<
    DeliveryDayEnd,
    'runOnce' | 'runHoldClock' | 'runRecipientNotices' | 'recordUnjudged' | 'recordTextsUnjudged'
  >;
  readonly logger: Logger;
  readonly metrics: Metrics;
  /** The elapsed time of a run, by which the clock stops starting pages before the run's budget is spent. */
  readonly clock: Pick<Clock, 'monotonicMilliseconds'>;
  /** How long the worker waits between checks: the worker's configuration, `DELIVERY_DAY_END_INTERVAL_MINUTES`. */
  readonly intervalMs: number;
  readonly maxRounds?: number;
  /** The longest one run may take: `DAY_END_RUN_BUDGET_MS` by default. */
  readonly budgetMs?: number;
}

/**
 * The lane as the delivery worker runs it: a periodic task, beside the others. A run goes on while a check was full, up to `MAX_DAY_END_ROUNDS`, and says what it did once, with counts and nothing
 * else; a run that found nothing says nothing. A run the function could not finish, and a hub it could not judge, are errors in the log on every check that meets them (counts and hub identifiers,
 * never a parcel, a number or a place) and gauges. A check that raises is counted as failed and raised again, for the worker's loop to log and to try again at the next interval.
 */
export function deliveryDayEndTask(options: DeliveryDayEndTaskOptions): PeriodicTask {
  const maxRounds = options.maxRounds ?? MAX_DAY_END_ROUNDS;
  const budgetMs = options.budgetMs ?? DAY_END_RUN_BUDGET_MS;
  // The hubs the last completed check of each kind could not judge, kept where a later check is busy or has no time: a lane that did not look never clears the figure.
  let draftHubs: readonly string[] | undefined;
  let holdHubs: readonly string[] | undefined;
  // The order the parts are taken in. A part that got no time in a run goes first in the next, so that a slow or busy one never starves another.
  let turns: readonly Part[] = ['notices', 'drafts', 'clock'];
  // The hubs with no morning time or switch, and the zones with no value while a parcel waits, told when they change and not at every check: an unset value is the normal state until the owner sets one.
  let unconfiguredTold = '';
  let unsetZonesTold = '';
  return {
    name: 'delivery-day-end',
    intervalMs: options.intervalMs,
    budgetMs,
    run: async (stop) => {
      const startedAt = options.clock.monotonicMilliseconds();
      const spent = (share: number): boolean =>
        options.clock.monotonicMilliseconds() - startedAt >= budgetMs * share;
      const done = { expired: 0, rolled: 0, kept: 0, failed: 0 };
      const held = { requeued: 0, notices: 0, reviews: 0, unjudged: 0 };
      const started = new Set<Part>();
      // What each part came to in this run, counted when the run has returned or raised (`delivery_day_end_parts_total`): a part the run never reached, because an earlier one raised, is not counted.
      const outcomes = new Map<Part, DayEndPartOutcome>();
      let drafted: readonly string[] | undefined;
      let heldHubs = undefined as readonly string[] | undefined;
      const drafts = async (): Promise<void> => {
        for (let round = 0; round < maxRounds && !stop.aborted; round += 1) {
          // A first check starts while the run has time for one; a later one leaves the clock its share.
          if (spent(round === 0 ? HOLD_CLOCK_BUDGET_SHARE : DRAFT_BUDGET_SHARE)) break;
          started.add('drafts');
          const report = await options.lane.runOnce();
          drafted = report.unjudgedHubs;
          done.expired += report.expired;
          done.rolled += report.rolled;
          done.kept += report.kept;
          done.failed += report.failed;
          for (let each = 0; each < report.expired; each += 1) {
            options.metrics.increment('delivery_day_end_expired_total');
          }
          for (let each = 0; each < report.rolled; each += 1) {
            options.metrics.increment('delivery_day_end_rolled_total');
          }
          for (let each = 0; each < report.failed; each += 1) {
            options.metrics.increment('delivery_day_end_run_failures_total');
          }
          // A check that expired nothing and failed nothing is the end of the work, full or not: the runs a lock kept it from are the next check's.
          if (!report.more || (report.expired === 0 && report.failed === 0)) break;
        }
        outcomes.set('drafts', started.has('drafts') ? 'DONE' : 'NO_TIME');
      };
      const clock = async (): Promise<void> => {
        let worked = false;
        for (let round = 0; round < MAX_HOLD_CLOCK_ROUNDS && !stop.aborted; round += 1) {
          if (spent(HOLD_CLOCK_BUDGET_SHARE)) break;
          started.add('clock');
          const page: HoldClockReport = await options.lane.runHoldClock();
          if (page.busy) break;
          worked = true;
          // What the page did to the holds, counted now that its transaction has committed: the moments a hold crosses its ages.
          for (const [result, count] of [
            ['REQUEUED', page.requeued],
            ['NOTICE_DECIDED', page.notices],
            ['REVIEW_PLACED', page.reviews],
            ['UNJUDGED', page.unjudged],
          ] as const) {
            for (let each = 0; each < count; each += 1) {
              options.metrics.increment('delivery_hold_clock_parcels_total', { result });
            }
          }
          heldHubs = page.unjudgedHubs;
          held.requeued += page.requeued;
          held.notices += page.notices;
          held.reviews += page.reviews;
          held.unjudged += page.unjudged;
          for (let each = 0; each < page.failed; each += 1) {
            options.metrics.increment('delivery_day_end_run_failures_total');
          }
          done.failed += page.failed;
          if (!page.more) break;
        }
        outcomes.set('clock', !started.has('clock') ? 'NO_TIME' : worked ? 'DONE' : 'BUSY');
      };
      const notices = async (): Promise<void> => {
        const told = { morning: 0, headsUp: 0, failed: 0 };
        const unconfigured = new Set<string>();
        const invalid = new Set<string>();
        const unsetZones = new Set<string>();
        let looked = false;
        let raised = false;
        try {
          for (let round = 0; round < MAX_RECIPIENT_NOTICE_ROUNDS && !stop.aborted; round += 1) {
            if (spent(round === 0 ? HOLD_CLOCK_BUDGET_SHARE : RECIPIENT_NOTICE_BUDGET_SHARE)) break;
            started.add('notices');
            const report = await options.lane.runRecipientNotices();
            if (report.busy) break;
            looked = true;
            told.morning += report.morning;
            told.headsUp += report.headsUp;
            told.failed += report.failed;
            // What the check decided is a draft (a notice and its envelope), counted now that its transaction has committed: the notification lane writes and sends the message.
            for (let each = 0; each < report.morning; each += 1) {
              countNoticeDecided(options.metrics, 'MORNING_TEXT');
            }
            for (let each = 0; each < report.headsUp; each += 1) {
              countNoticeDecided(options.metrics, 'HEADS_UP');
            }
            for (const hub of report.unconfiguredHubs) unconfigured.add(hub);
            for (const hub of report.invalidHubs) invalid.add(hub);
            for (const zone of report.unsetZones) unsetZones.add(zone);
            if (!report.more) break;
          }
        } catch (error) {
          raised = true;
          options.metrics.increment('delivery_day_end_runs_total', { outcome: 'FAILED' });
          options.logger.error(
            { error_type: error instanceof Error ? error.constructor.name : typeof error },
            'the recipient texts could not be checked',
          );
        }
        outcomes.set(
          'notices',
          raised ? 'FAILED' : !started.has('notices') ? 'NO_TIME' : looked ? 'DONE' : 'BUSY',
        );
        if (!looked) return;
        options.lane.recordTextsUnjudged({
          hubNotSet: unconfigured.size,
          hubUnusable: invalid.size,
          zoneNotSet: unsetZones.size,
        });
        const unset = [...unconfigured].sort().join(',');
        if (unset !== unconfiguredTold && unset !== '') {
          options.logger.warn(
            { hubs: [...unconfigured].sort() },
            'recipient texts are not sent for a hub: it has set no time for the morning text, or no heads-up switch',
          );
        }
        unconfiguredTold = unset;
        const zones = [...unsetZones].sort().join(',');
        if (zones !== unsetZonesTold && zones !== '') {
          options.logger.warn(
            { zones: [...unsetZones].sort() },
            'heads-up texts are not sent for a zone with a parcel waiting: nobody has set its value',
          );
        }
        unsetZonesTold = zones;
        if (invalid.size > 0) {
          options.logger.error(
            { hubs: [...invalid].sort() },
            'recipient texts are not sent for a hub: a morning time, a heads-up switch or a zone value is not usable',
          );
        }
        if (told.morning + told.headsUp > 0) {
          options.logger.info(
            { morning_texts: told.morning, heads_ups: told.headsUp },
            'recipient texts decided',
          );
        }
        if (told.failed > 0) {
          options.logger.error(
            { parcels_failed: told.failed },
            'a recipient text could not be decided: it is tried again at the next check',
          );
        }
      };
      try {
        const parts: Record<Part, () => Promise<void>> = { notices, drafts, clock };
        for (const part of turns) {
          if (stop.aborted) break;
          try {
            await parts[part]();
          } catch (error) {
            outcomes.set(part, 'FAILED');
            throw error;
          }
        }
        if (held.requeued + held.notices + held.reviews > 0) {
          options.logger.info(
            {
              parcels_requeued: held.requeued,
              sender_notices: held.notices,
              senior_reviews: held.reviews,
            },
            'holding area clock moved held parcels',
          );
        }
        if (held.unjudged > 0) {
          options.logger.error(
            { parcels_unjudged: held.unjudged, hubs: heldHubs },
            'holding area clock cannot judge held parcels: a hub is missing one of its hold settings',
          );
        }
      } catch (error) {
        options.metrics.increment('delivery_day_end_runs_total', { outcome: 'FAILED' });
        throw error;
      } finally {
        for (const part of turns) {
          const outcome = outcomes.get(part);
          // A part left without time because the worker is stopping is no part starved.
          if (outcome === undefined || (outcome === 'NO_TIME' && stop.aborted)) continue;
          options.metrics.increment('delivery_day_end_parts_total', {
            part: PART_LABEL[part],
            outcome,
          });
        }
        turns = [
          ...turns.filter((part) => !started.has(part)),
          ...turns.filter((part) => started.has(part)),
        ];
      }
      if (drafted === undefined && heldHubs === undefined) return;
      options.metrics.increment('delivery_day_end_runs_total', { outcome: 'CHECKED' });
      // One gauge for the hubs the lane cannot judge, for their drafts or for the parcels they hold, each once. It is cleared only once both kinds of check have been seen clean.
      draftHubs = drafted ?? draftHubs;
      holdHubs = heldHubs ?? holdHubs;
      const unable = new Set([...(draftHubs ?? []), ...(holdHubs ?? [])]);
      if (unable.size > 0 || (draftHubs !== undefined && holdHubs !== undefined)) {
        options.lane.recordUnjudged(unable.size);
      }
      if (done.expired > 0) {
        options.logger.info(
          { runs_expired: done.expired, parcels_moved: done.rolled, parcels_left: done.kept },
          'day-end lane expired the drafts whose day had ended',
        );
      }
      if (done.failed > 0) {
        options.logger.error(
          { runs_failed: done.failed },
          'day-end lane could not expire a run: it was left whole and is tried again at the next check',
        );
      }
      if (drafted !== undefined && drafted.length > 0) {
        options.logger.error(
          { hubs: drafted },
          'day-end lane cannot judge a hub: its delivery_operating_day_end is missing or unusable, and a draft of a day not after today is not expired there',
        );
      }
    },
  };
}
