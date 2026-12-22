import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { PgDialect } from 'drizzle-orm/pg-core';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { ManualClock } from '../../../test-support/manual-clock.js';
import type { SecurityContext } from '../../database/transaction-context.js';
import { BoundedMetrics } from '../../metrics/bounded.metrics.adapter.js';
import { renderExposition } from '../../metrics/exposition.js';
import { DELIVERY_WORKER_PRINCIPAL_ID } from '../delivery-parameters.js';
import {
  DAY_END_BATCH_SIZE,
  DAY_END_RUN_BUDGET_MS,
  DeliveryDayEnd,
  deliveryDayEndTask,
  MAX_HOLD_CLOCK_ROUNDS,
  MAX_RECIPIENT_NOTICE_ROUNDS,
  textsUnjudgedGauges,
  type DayEndReport,
  type HoldClockReport,
  type RecipientNoticeReport,
  type RecipientTextsUnjudged,
} from './delivery-day-end.js';

/** The series the Batch 12 signals added, kept apart from the lane's older counters so that what the older tests count stays as it was. */
const SIGNALS = new Set([
  'delivery_day_end_parts_total',
  'delivery_hold_clock_parcels_total',
  'delivery_notices_total',
]);

/**
 * The day-end lane (SLICE-002, task C5) without a database: the context it opens, the one function it calls and with what, the report it reads from the answer, and the task that runs it on the
 * worker's schedule (the rounds, the counters, what it says and what it keeps as the worker's health). What the function does to the rows is `delivery-day-end.db.test.ts`.
 */
describe('the day-end lane’s call (the one function of migration 0217)', () => {
  const fakeDatabase = (answer: unknown) => {
    const seen: { context?: SecurityContext; statement?: { sql: string; params: unknown[] } } = {};
    return {
      seen,
      database: {
        transactionWithContext: <T>(
          context: SecurityContext,
          work: (tx: { execute: (statement: never) => Promise<{ rows: unknown[] }> }) => Promise<T>,
        ): Promise<T> => {
          seen.context = context;
          return work({
            execute: (statement) => {
              seen.statement = new PgDialect().sqlToQuery(statement);
              return Promise.resolve({ rows: answer === undefined ? [] : [answer] });
            },
          });
        },
      },
    };
  };

  // Break caught: the lane opened under another capability or principal, asked for another batch than it was given, or called another function.
  it('opens the lane’s context, calls the function with the batch, and reads the report from its answer', async () => {
    const { seen, database } = fakeDatabase({
      out_expired: 2,
      out_rolled: 5,
      out_kept: 1,
      out_failed: 0,
      out_more: true,
      out_unjudged_hubs: ['5eed0100-0000-4000-8000-000000000001'],
    });
    const lane = new DeliveryDayEnd({
      database: database as never,
      clock: new ManualClock(),
      batchSize: 40,
    });

    const report = await lane.runOnce();

    expect(report).toEqual({
      expired: 2,
      rolled: 5,
      kept: 1,
      failed: 0,
      more: true,
      unjudgedHubs: ['5eed0100-0000-4000-8000-000000000001'],
    });
    expect(seen.context).toMatchObject({
      principalType: 'SYSTEM',
      principalId: DELIVERY_WORKER_PRINCIPAL_ID,
      surface: 'SYSTEM',
      taskCapability: 'delivery_day_end',
    });
    expect(seen.statement?.sql).toContain('melarc.expire_delivery_drafts(');
    expect(seen.statement?.params).toEqual([40]);
  });

  // Break caught: a null list of hubs taken for a failure, an empty answer for a report, or a batch the function refuses.
  it('reads a null list of hubs as none, an answer that is not there as a failure, and bounds the batch', async () => {
    const none = fakeDatabase({
      out_expired: 0,
      out_rolled: 0,
      out_kept: 0,
      out_failed: 0,
      out_more: false,
      out_unjudged_hubs: null,
    });
    expect(
      (
        await new DeliveryDayEnd({
          database: none.database as never,
          clock: new ManualClock(),
        }).runOnce()
      ).unjudgedHubs,
    ).toEqual([]);
    const nothing = fakeDatabase(undefined);
    await expect(
      new DeliveryDayEnd({
        database: nothing.database as never,
        clock: new ManualClock(),
      }).runOnce(),
    ).rejects.toThrow(/no answer/);
    for (const batchSize of [0, -1, 201, 1.5]) {
      expect(
        () => new DeliveryDayEnd({ database: {} as never, clock: new ManualClock(), batchSize }),
        String(batchSize),
      ).toThrow(RangeError);
    }
    expect(DAY_END_BATCH_SIZE).toBeLessThanOrEqual(200);
    for (const noticeBatchSize of [0, 501, 2.5]) {
      expect(
        () =>
          new DeliveryDayEnd({ database: {} as never, clock: new ManualClock(), noticeBatchSize }),
        String(noticeBatchSize),
      ).toThrow(RangeError);
    }
  });

  // Break caught: a lane that reports a figure of hubs before it has looked (zero reads as "all judged").
  it('has no figure of unjudged hubs until a check has run to its end', () => {
    const lane = new DeliveryDayEnd({ database: {} as never, clock: new ManualClock() });
    expect(lane.unjudgedHubs).toBeUndefined();
    lane.recordUnjudged(2);
    expect(lane.unjudgedHubs).toBe(2);
  });
});

describe('the cadence is the worker’s configuration, never a constant in code', () => {
  // Break caught: a cadence written into the lane or the worker's composition, where a configuration that says another value would be ignored.
  it('writes no cadence in the lane or in the composition of the worker', () => {
    for (const file of ['delivery-day-end.ts', '../../../delivery-worker-runtime.ts']) {
      const text = readFileSync(resolve(import.meta.dirname, file), 'utf8');
      expect(text, file).not.toMatch(/\b15\s*\*\s*60/);
      expect(text, file).not.toMatch(/\b900_?000\b/);
    }
  });
});

describe('the day-end lane as a task of the worker', () => {
  const report = (over: Partial<DayEndReport> = {}): DayEndReport => ({
    expired: 0,
    rolled: 0,
    kept: 0,
    failed: 0,
    more: false,
    unjudgedHubs: [],
    ...over,
  });
  const page = (over: Partial<HoldClockReport> = {}): HoldClockReport => ({
    checked: 0,
    requeued: 0,
    notices: 0,
    reviews: 0,
    failed: 0,
    unjudged: 0,
    more: false,
    busy: false,
    unjudgedHubs: [],
    ...over,
  });
  const texts = (over: Partial<RecipientNoticeReport> = {}): RecipientNoticeReport => ({
    morning: 0,
    headsUp: 0,
    failed: 0,
    more: false,
    busy: false,
    unconfiguredHubs: [],
    invalidHubs: [],
    unsetZones: [],
    ...over,
  });
  const arrange = (
    reports: (DayEndReport | Error)[],
    options: {
      maxRounds?: number;
      notices?: (RecipientNoticeReport | Error)[];
      pages?: HoldClockReport[];
      msPerPage?: number;
      msPerDraft?: number;
      msPerNotice?: number;
    } = {},
  ) => {
    const {
      pages = [page()],
      msPerPage = 0,
      msPerDraft = 0,
      msPerNotice = 0,
      notices = [texts()],
      ...taskOptions
    } = options;
    const noticeAnswers = [...notices];
    const warn = vi.fn();
    const order: string[] = [];
    const clock = new ManualClock();
    const holdPages = [...pages];
    const answers = [...reports];
    const counted: string[] = [];
    const signals: string[] = [];
    const recorded: number[] = [];
    const unjudgedTexts: RecipientTextsUnjudged[] = [];
    const info = vi.fn();
    const error = vi.fn();
    const lane = {
      runOnce: vi.fn(() => {
        order.push('drafts');
        clock.advance(msPerDraft);
        const next = answers.shift();
        if (next === undefined)
          throw new Error('the lane looked more often than the test expected');
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      }),
      runHoldClock: vi.fn(() => {
        order.push('clock');
        clock.advance(msPerPage);
        return Promise.resolve((holdPages.length > 1 ? holdPages.shift() : holdPages[0]) ?? page());
      }),
      runRecipientNotices: vi.fn(() => {
        clock.advance(msPerNotice);
        const next =
          (noticeAnswers.length > 1 ? noticeAnswers.shift() : noticeAnswers[0]) ?? texts();
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      }),
      recordUnjudged: (count: number) => void recorded.push(count),
      recordTextsUnjudged: (figures: RecipientTextsUnjudged) => void unjudgedTexts.push(figures),
    };
    const task = deliveryDayEndTask({
      lane,
      logger: { info, warn, error } as unknown as Logger,
      metrics: {
        increment: (name: string, labels?: Readonly<Record<string, string>>) => {
          if (SIGNALS.has(name)) {
            signals.push(
              `${name}{${Object.entries(labels ?? {})
                .map(([label, value]) => `${label}=${value}`)
                .join(',')}}`,
            );
            return;
          }
          counted.push(labels === undefined ? name : `${name}:${labels.outcome ?? ''}`);
        },
        observe: () => undefined,
      },
      intervalMs: 15 * 60_000,
      clock,
      ...taskOptions,
    });
    return { task, lane, counted, signals, recorded, unjudgedTexts, info, warn, error, order };
  };

  // Break caught: a task on another cadence than it was given, or with no budget of its own.
  it('runs on the cadence it is given, under a budget of its own', () => {
    const { task } = arrange([]);
    expect(task.name).toBe('delivery-day-end');
    expect(task.intervalMs).toBe(15 * 60_000);
    expect(task.budgetMs).toBe(DAY_END_RUN_BUDGET_MS);
  });

  // Break caught: a check that finds nothing and says something (noise every interval for ever), or counts nothing.
  it('says nothing about a check that found nothing, and counts it as checked', async () => {
    const { task, counted, recorded, info, error } = arrange([report()]);
    await task.run(new AbortController().signal);
    expect(counted).toEqual(['delivery_day_end_runs_total:CHECKED']);
    expect(recorded).toEqual([0]);
    expect(info).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  // Break caught: a full check that is not repeated (a backlog left for a quarter of an hour), one that is repeated for ever, or what it did not counted.
  it('goes on while a check was full, counts what it did and says it once, with counts alone', async () => {
    const { task, counted, info } = arrange([
      report({ expired: 2, rolled: 4, more: true }),
      report({ expired: 1, rolled: 1, kept: 1, more: false }),
    ]);
    await task.run(new AbortController().signal);
    expect(counted.filter((each) => each === 'delivery_day_end_expired_total')).toHaveLength(3);
    expect(counted.filter((each) => each === 'delivery_day_end_rolled_total')).toHaveLength(5);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[0]).toEqual({ runs_expired: 3, parcels_moved: 5, parcels_left: 1 });
  });

  // Break caught: a full check that expired nothing repeated for ever, or a lane that is not bounded by its rounds.
  it('stops at a full check that did nothing and at its rounds', async () => {
    const stalled = arrange([report({ more: true })]);
    await stalled.task.run(new AbortController().signal);
    expect(stalled.lane.runOnce).toHaveBeenCalledTimes(1);
    const bounded = arrange(
      Array.from({ length: 3 }, () => report({ expired: 1, more: true })),
      { maxRounds: 3 },
    );
    await bounded.task.run(new AbortController().signal);
    expect(bounded.lane.runOnce).toHaveBeenCalledTimes(3);
  });

  // Break caught: a run that failed inside a check, or a hub it could not judge, passed over in silence.
  it('tells a run that failed and a hub it could not judge, every check, and keeps the figure of the hubs', async () => {
    const { task, error, recorded, counted } = arrange([
      report({ failed: 2, expired: 1, unjudgedHubs: ['5eed0100-0000-4000-8000-000000000001'] }),
    ]);
    await task.run(new AbortController().signal);
    expect(error).toHaveBeenCalledTimes(2);
    expect(error.mock.calls[0]?.[0]).toEqual({ runs_failed: 2 });
    expect(error.mock.calls[1]?.[0]).toEqual({ hubs: ['5eed0100-0000-4000-8000-000000000001'] });
    expect(recorded).toEqual([1]);
    expect(counted.filter((each) => each === 'delivery_day_end_run_failures_total')).toHaveLength(
      2,
    );
  });

  // Break caught: a check that raises counted as checked, or swallowed so that the worker's loop never sees it.
  it('counts a check that raised as failed and raises it again, recording no figure', async () => {
    const { task, counted, recorded } = arrange([new Error('the database is away')]);
    await expect(task.run(new AbortController().signal)).rejects.toThrow('the database is away');
    expect(counted).toEqual(['delivery_day_end_runs_total:FAILED']);
    expect(recorded).toEqual([]);
  });

  // Break caught: a hold clock that stops after one page while more is left, or one that goes on for ever when the place is held by another worker.
  it('takes pages of the holding clock while more is left, and none while another worker holds the place', async () => {
    const more = arrange([report()], {
      pages: [page({ more: true, requeued: 3 }), page({ more: false, notices: 1 })],
    });
    await more.task.run(new AbortController().signal);
    expect(more.lane.runHoldClock).toHaveBeenCalledTimes(2);
    expect(more.info.mock.calls[0]?.[0]).toEqual({
      parcels_requeued: 3,
      sender_notices: 1,
      senior_reviews: 0,
    });
    const busy = arrange([report()], { pages: [page({ busy: true, more: false })] });
    await busy.task.run(new AbortController().signal);
    expect(busy.lane.runHoldClock).toHaveBeenCalledTimes(1);
    expect(busy.counted).toEqual(['delivery_day_end_runs_total:CHECKED']);
  });

  // Break caught: a long backlog that runs the check into its budget (a failed check), instead of leaving the rest to the next one, or more than the rounds.
  it('starts no page after three quarters of its budget, nor beyond its rounds', async () => {
    const slow = arrange([report()], { pages: [page({ more: true })], msPerPage: 20_000 });
    await slow.task.run(new AbortController().signal);
    // 0 s, 20 s and 40 s start a page; 60 s is past three quarters of the 60 s budget.
    expect(slow.lane.runHoldClock).toHaveBeenCalledTimes(3);
    expect(slow.counted).toEqual(['delivery_day_end_runs_total:CHECKED']);
    const endless = arrange([report()], { pages: [page({ more: true })] });
    await endless.task.run(new AbortController().signal);
    expect(endless.lane.runHoldClock).toHaveBeenCalledTimes(MAX_HOLD_CLOCK_ROUNDS);
  });

  // Break caught: held parcels that cannot be judged left out of the gauge, or a hub counted twice, or the figure kept after a clean check.
  it('keeps one figure of the hubs it cannot judge, for their drafts or their held parcels, and clears it after a clean check', async () => {
    const one = '5eed0100-0000-4000-8000-000000000001';
    const two = '5eed0100-0000-4000-8000-000000000002';
    const dirty = arrange([report({ unjudgedHubs: [one] })], {
      pages: [page({ unjudged: 4, unjudgedHubs: [one, two] })],
    });
    await dirty.task.run(new AbortController().signal);
    expect(dirty.recorded).toEqual([2]);
    expect(dirty.error.mock.calls.map((call) => call[0] as unknown)).toContainEqual({
      parcels_unjudged: 4,
      hubs: [one, two],
    });
    const clean = arrange([report(), report()]);
    await clean.task.run(new AbortController().signal);
    expect(clean.recorded).toEqual([0]);
  });

  // Break caught (the second review's probe): a page of the holding clock started after the drafts had already spent the run, and the clock never run at all while they stay slow.
  it('starts no holding check once the drafts have spent the run, and gives the clock the first turn of the next', async () => {
    const slow = arrange([report(), report()], { msPerDraft: 60_100 });
    await slow.task.run(new AbortController().signal);
    expect(slow.lane.runHoldClock).not.toHaveBeenCalled();
    await slow.task.run(new AbortController().signal);
    expect(slow.order).toEqual(['drafts', 'clock', 'drafts']);
  });

  // Break caught: the drafts taking the whole run, so that the held parcels wait on a later one.
  it('leaves the holding clock its share when the drafts have more to do', async () => {
    const busy = arrange(
      Array.from({ length: 6 }, () => report({ more: true, expired: 1 })),
      { msPerDraft: 10_000 },
    );
    await busy.task.run(new AbortController().signal);
    expect(busy.order).toEqual(['drafts', 'drafts', 'drafts', 'clock']);
  });

  // Break caught (the second review's probe): a check that did not look clearing the figure of a hub that still cannot be judged.
  it('keeps the figure while a check is busy, and clears it only after a clean one', async () => {
    const one = '5eed0100-0000-4000-8000-000000000001';
    const held = page({ unjudged: 1, unjudgedHubs: [one] });
    const lane = arrange(
      Array.from({ length: 4 }, () => report()),
      { pages: [held, held, page({ busy: true, more: false }), page()] },
    );
    for (let run = 0; run < 4; run += 1) await lane.task.run(new AbortController().signal);
    expect(lane.recorded).toEqual([1, 1, 1, 0]);
  });

  // Break caught: the recipient's texts left waiting behind the drafts, or their failure stopping the drafts and the clock.
  it("decides the recipient's texts first, and runs the drafts and the clock even when that check fails", async () => {
    const failing = arrange([report()], { notices: [new Error('no answer')] });
    await failing.task.run(new AbortController().signal);
    expect(failing.lane.runRecipientNotices.mock.invocationCallOrder[0]).toBeLessThan(
      failing.lane.runOnce.mock.invocationCallOrder[0] ?? 0,
    );
    expect(failing.order).toEqual(['drafts', 'clock']);
    expect(failing.counted).toEqual([
      'delivery_day_end_runs_total:FAILED',
      'delivery_day_end_runs_total:CHECKED',
    ]);
    expect(failing.error).toHaveBeenCalledWith(
      { error_type: 'Error' },
      'the recipient texts could not be checked',
    );
  });

  // Break caught: slow texts taking the whole run every time, so that the drafts and the held parcels are never judged (or the other way round).
  it('gives the parts that got no time the first turn of the next run, whichever is slow', async () => {
    const slow = arrange([report(), report(), report()], { msPerNotice: 50_000 });
    await slow.task.run(new AbortController().signal);
    expect(slow.order).toEqual([]);
    await slow.task.run(new AbortController().signal);
    await slow.task.run(new AbortController().signal);
    expect(slow.order).toEqual(['drafts', 'clock', 'drafts', 'clock']);
    expect(slow.lane.runRecipientNotices).toHaveBeenCalledTimes(3);
    // Where the drafts are the slow one, the texts and the clock go first the run after.
    const both = arrange([report(), report()], { msPerDraft: 60_100 });
    await both.task.run(new AbortController().signal);
    await both.task.run(new AbortController().signal);
    expect(both.lane.runRecipientNotices).toHaveBeenCalledTimes(2);
    expect(both.lane.runHoldClock).toHaveBeenCalledTimes(1);
  });

  // Break caught: a backlog of texts left to the next run though there is time, pages taken past their share, or a place another worker holds asked again.
  it('takes pages of the texts while more is left, inside their share, and none while another worker holds the place', async () => {
    const paged = arrange([report()], {
      notices: [
        texts({ more: true, morning: 200 }),
        texts({ more: true, morning: 5 }),
        texts({ headsUp: 3 }),
      ],
    });
    await paged.task.run(new AbortController().signal);
    expect(paged.lane.runRecipientNotices).toHaveBeenCalledTimes(3);
    expect(paged.info).toHaveBeenCalledWith(
      { morning_texts: 205, heads_ups: 3 },
      'recipient texts decided',
    );
    const slow = arrange([report()], { notices: [texts({ more: true })], msPerNotice: 8_000 });
    await slow.task.run(new AbortController().signal);
    // 0 s and 8 s start a page; 16 s is past a quarter of the 60 s budget.
    expect(slow.lane.runRecipientNotices).toHaveBeenCalledTimes(2);
    const endless = arrange([report()], { notices: [texts({ more: true })] });
    await endless.task.run(new AbortController().signal);
    expect(endless.lane.runRecipientNotices).toHaveBeenCalledTimes(MAX_RECIPIENT_NOTICE_ROUNDS);
    const busy = arrange([report()], { notices: [texts({ busy: true })] });
    await busy.task.run(new AbortController().signal);
    expect(busy.lane.runRecipientNotices).toHaveBeenCalledTimes(1);
  });

  // Break caught: an unset morning time or zone logged at every check, or a value nobody can use never told.
  it('tells a hub or a zone with no value once while it stays so, and an unusable one at every check', async () => {
    const hub = '5eed0100-0000-4000-8000-000000000001';
    const zone = '5eed0100-0000-4000-8000-0000000000aa';
    const unset = texts({ unconfiguredHubs: [hub], unsetZones: [zone] });
    const lane = arrange(
      Array.from({ length: 3 }, () => report()),
      { notices: [unset, unset, texts({ invalidHubs: [hub] })] },
    );
    for (let run = 0; run < 3; run += 1) await lane.task.run(new AbortController().signal);
    expect(lane.warn).toHaveBeenCalledTimes(2);
    expect(lane.warn).toHaveBeenCalledWith(
      { zones: [zone] },
      expect.stringContaining('nobody has set'),
    );
    expect(lane.error).toHaveBeenCalledWith({ hubs: [hub] }, expect.stringContaining('not usable'));
  });

  // Break caught: a lane that has never seen the holding clock run reading "no hub" for it.
  it('claims no clean figure before the holding clock has been seen', async () => {
    const never = arrange([report()], { pages: [page({ busy: true, more: false })] });
    await never.task.run(new AbortController().signal);
    expect(never.recorded).toEqual([]);
  });

  // Break caught: a run told to stop before it looked that records a figure (a lane that has not looked read as one that found nothing).
  it('records nothing when it was told to stop before it looked', async () => {
    const { task, lane, recorded, counted } = arrange([]);
    const stop = new AbortController();
    stop.abort();
    await task.run(stop.signal);
    expect(lane.runOnce).not.toHaveBeenCalled();
    expect(recorded).toEqual([]);
    expect(counted).toEqual([]);
  });

  // Break caught (Batch 12, Part E): a part of a run that raised, was starved or found its place held read as a part that ran, so that no signal says which part of the lane is not working.
  it('counts each part of a run once, by what it came to', async () => {
    const parts = (signals: readonly string[]): string[] =>
      signals.filter((each) => each.startsWith('delivery_day_end_parts_total')).toSorted();
    const done = arrange([report()]);
    await done.task.run(new AbortController().signal);
    expect(parts(done.signals)).toEqual([
      'delivery_day_end_parts_total{part=CLOCK,outcome=DONE}',
      'delivery_day_end_parts_total{part=DRAFTS,outcome=DONE}',
      'delivery_day_end_parts_total{part=NOTICES,outcome=DONE}',
    ]);
    // The texts took the run: the drafts and the clock got no time, and are the first of the next run.
    const starved = arrange([report(), report()], { msPerNotice: 50_000 });
    await starved.task.run(new AbortController().signal);
    expect(parts(starved.signals)).toEqual([
      'delivery_day_end_parts_total{part=CLOCK,outcome=NO_TIME}',
      'delivery_day_end_parts_total{part=DRAFTS,outcome=NO_TIME}',
      'delivery_day_end_parts_total{part=NOTICES,outcome=DONE}',
    ]);
    await starved.task.run(new AbortController().signal);
    expect(parts(starved.signals).filter((each) => each.endsWith('DONE}'))).toHaveLength(4);
    // Another worker holds the places of the texts and of the clock; the drafts are the lane's own.
    const busy = arrange([report()], {
      notices: [texts({ busy: true })],
      pages: [page({ busy: true })],
    });
    await busy.task.run(new AbortController().signal);
    expect(parts(busy.signals)).toEqual([
      'delivery_day_end_parts_total{part=CLOCK,outcome=BUSY}',
      'delivery_day_end_parts_total{part=DRAFTS,outcome=DONE}',
      'delivery_day_end_parts_total{part=NOTICES,outcome=BUSY}',
    ]);
  });

  // Break caught: a part that raised counted as done, or the parts an earlier one kept from running counted as starved.
  it('counts a part that raised as failed, and counts no part it did not reach', async () => {
    const drafts = arrange([new Error('the database is away')]);
    await expect(drafts.task.run(new AbortController().signal)).rejects.toThrow('away');
    expect(drafts.signals).toEqual([
      'delivery_day_end_parts_total{part=NOTICES,outcome=DONE}',
      'delivery_day_end_parts_total{part=DRAFTS,outcome=FAILED}',
    ]);
    // The texts' own failure is caught and the lane goes on to the drafts and the clock.
    const texted = arrange([report()], { notices: [new Error('no answer')] });
    await texted.task.run(new AbortController().signal);
    expect(texted.signals.toSorted()).toEqual([
      'delivery_day_end_parts_total{part=CLOCK,outcome=DONE}',
      'delivery_day_end_parts_total{part=DRAFTS,outcome=DONE}',
      'delivery_day_end_parts_total{part=NOTICES,outcome=FAILED}',
    ]);
  });

  // Break caught: a run told to stop that counts the parts it never began as starved (a worker shutting down is no part starved).
  it('counts no part of a run that was told to stop before it began', async () => {
    const { task, signals } = arrange([]);
    const stop = new AbortController();
    stop.abort();
    await task.run(stop.signal);
    expect(signals).toEqual([]);
  });

  // Break caught: the moves of the holding clock left uncounted, counted under another result, or counted for a page another worker held.
  it('counts what the holding clock did to the held parcels of each page, by result, and nothing for a page it did not take', async () => {
    const moved = (signals: readonly string[], result: string): number =>
      signals.filter((each) => each === `delivery_hold_clock_parcels_total{result=${result}}`)
        .length;
    const paged = arrange([report()], {
      pages: [
        page({ more: true, requeued: 2, notices: 1, reviews: 3, unjudged: 1 }),
        page({ requeued: 1 }),
      ],
    });
    await paged.task.run(new AbortController().signal);
    expect(moved(paged.signals, 'REQUEUED')).toBe(3);
    expect(moved(paged.signals, 'NOTICE_DECIDED')).toBe(1);
    expect(moved(paged.signals, 'REVIEW_PLACED')).toBe(3);
    expect(moved(paged.signals, 'UNJUDGED')).toBe(1);
    const busy = arrange([report()], { pages: [page({ busy: true, requeued: 9 })] });
    await busy.task.run(new AbortController().signal);
    expect(moved(busy.signals, 'REQUEUED')).toBe(0);
  });

  // Break caught: the texts the lane decided counted as sent (a draft is not a message that left), counted under the other notice, or counted for a check that was held by another worker.
  it("counts the recipient's texts the lane decided as drafts, by notice", async () => {
    const decided = (signals: readonly string[], notice: string): number =>
      signals.filter(
        (each) => each === `delivery_notices_total{notice=${notice},channel=SMS,stage=DECIDED}`,
      ).length;
    const paged = arrange([report()], {
      notices: [texts({ more: true, morning: 2 }), texts({ morning: 1, headsUp: 1 })],
    });
    await paged.task.run(new AbortController().signal);
    expect(decided(paged.signals, 'MORNING_TEXT')).toBe(3);
    expect(decided(paged.signals, 'HEADS_UP')).toBe(1);
    expect(paged.signals.filter((each) => each.startsWith('delivery_notices_total'))).toHaveLength(
      4,
    );
    const busy = arrange([report()], { notices: [texts({ busy: true, morning: 5 })] });
    await busy.task.run(new AbortController().signal);
    expect(busy.signals.filter((each) => each.startsWith('delivery_notices_total'))).toEqual([]);
  });

  // Break caught: the hubs and zones the texts could not judge counted twice for a place told on two pages, kept from a check that did not look, or read for a lane that has not looked.
  it('keeps what the latest check of the texts could not judge, once for each hub and zone, and nothing from a check that did not look', async () => {
    const hub = '5eed0100-0000-4000-8000-000000000001';
    const other = '5eed0100-0000-4000-8000-000000000002';
    const zone = '5eed0100-0000-4000-8000-0000000000aa';
    const told = arrange([report()], {
      notices: [
        texts({ more: true, unconfiguredHubs: [hub, other], unsetZones: [zone] }),
        texts({ unconfiguredHubs: [hub], invalidHubs: [other] }),
      ],
    });
    await told.task.run(new AbortController().signal);
    expect(told.unjudgedTexts).toEqual([{ hubNotSet: 2, hubUnusable: 1, zoneNotSet: 1 }]);
    const busy = arrange([report()], { notices: [texts({ busy: true, unconfiguredHubs: [hub] })] });
    await busy.task.run(new AbortController().signal);
    expect(busy.unjudgedTexts).toEqual([]);
    const clean = arrange([report()]);
    await clean.task.run(new AbortController().signal);
    expect(clean.unjudgedTexts).toEqual([{ hubNotSet: 0, hubUnusable: 0, zoneNotSet: 0 }]);
  });
});

describe('the lane’s memory of what the recipient’s texts could not judge (SLICE-002, Batch 12, Part E)', () => {
  // Break caught: a lane that has not looked read as one that found nothing, or a figure that is not served as the gauge the catalogue defines.
  it('has no figure before a check has looked, keeps the latest, and serves it as the catalogue’s gauge', () => {
    const lane = new DeliveryDayEnd({ database: {} as never, clock: new ManualClock() });
    expect(lane.textsUnjudged).toBeUndefined();
    lane.recordTextsUnjudged({ hubNotSet: 2, hubUnusable: 0, zoneNotSet: 1 });
    expect(lane.textsUnjudged).toEqual({ hubNotSet: 2, hubUnusable: 0, zoneNotSet: 1 });
    const text = renderExposition(
      new BoundedMetrics({ policy: 'throw', clock: new ManualClock() }).snapshot(),
      textsUnjudgedGauges(lane.textsUnjudged ?? { hubNotSet: -1, hubUnusable: -1, zoneNotSet: -1 }),
    );
    expect(text).toContain('delivery_recipient_texts_unjudged{cause="HUB_NOT_SET"} 2');
    expect(text).toContain('delivery_recipient_texts_unjudged{cause="HUB_UNUSABLE"} 0');
    expect(text).toContain('delivery_recipient_texts_unjudged{cause="ZONE_NOT_SET"} 1');
  });
});
