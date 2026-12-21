import { appendFileSync } from 'node:fs';

import pg from 'pg';

import { API_RUNTIME_ROLE } from '../../../src/platform/config/load-config.js';
import { normalizeStatement } from '../../../src/test-support/work-shape.js';
import { clientFor, type TestDatabase } from './test-database.js';

/**
 * What the targeted measurements of SLICE-002 (Batch 12, Part E, items 4 and 5) share: the statements the application's login sent while one request ran, grouped into the transactions they were sent in
 * (the act's own, the request's authentication and **the incidental session write** that records activity, which is counted apart), the individual samples of a time, and the real plans of a read.
 *
 * **A plan is the database's own, read-only, on the disposable database.** The statements of one real request are recorded as the driver was given them (text and values), and the transaction that
 * does the work is replayed on a connection of its own as the application's login (`SET ROLE`), with `auto_explain` loaded for that session alone (`LOAD`, `SET`: no server setting is touched) so that **every
 * statement a function runs inside is explained too** (`log_nested_statements`), delivered to the client as notices. The replay ends in `ROLLBACK`, whatever the request did; a read writes nothing. Where
 * `auto_explain` cannot be loaded the plans are the top-level statements' `EXPLAIN (ANALYZE, BUFFERS)`, and the report says so. Nothing in this file is imported by the production tree.
 */

/** One statement the application's login sent, as the driver was given it. */
export interface SentStatement {
  readonly text: string;
  readonly values: readonly unknown[];
  /** `normalizeStatement`: the shape `kit.trace()` returns, so the counts here mean what the kit's mean. */
  readonly shape: string;
}

interface Connected {
  readonly connectionParameters?: { readonly user?: string };
}

let capturing = false;

/** Runs `work` and returns it with what the login sent meanwhile, in order. One capture at a time, and none beside `kit.trace()`. */
export async function capturingStatements<T>(
  work: () => Promise<T>,
  user: string = API_RUNTIME_ROLE,
): Promise<{ readonly result: T; readonly statements: SentStatement[] }> {
  if (capturing) throw new Error('A statement capture is already running: one at a time');
  capturing = true;
  // What the driver was given, kept as it came: the shape of each statement is worked out after the work, so that recording costs the request a push and nothing else.
  const raw: { text: string; values: unknown[] }[] = [];
  const driver = pg.Client.prototype as unknown as {
    query: (this: Connected, ...query: unknown[]) => unknown;
  };
  const original = driver.query;
  driver.query = function (this: Connected, ...query: unknown[]): unknown {
    if (this.connectionParameters?.user === user) {
      const first = query[0];
      const text =
        typeof first === 'string'
          ? first
          : typeof first === 'object' && first !== null && 'text' in first
            ? first.text
            : undefined;
      if (typeof text === 'string') {
        const configured =
          typeof first === 'object' && first !== null && 'values' in first
            ? first.values
            : undefined;
        const values = Array.isArray(query[1])
          ? (query[1] as unknown[])
          : Array.isArray(configured)
            ? (configured as unknown[])
            : [];
        raw.push({ text, values });
      }
    }
    return original.apply(this, query);
  };
  let result: T;
  try {
    result = await work();
  } finally {
    driver.query = original;
    capturing = false;
  }
  return {
    result,
    statements: raw.map((each) => ({ ...each, shape: normalizeStatement(each.text) })),
  };
}

/** What a transaction of a request is: the work of the act, the authentication of its session, or the activity write the request leaves behind (incidental: it depends on when the session last wrote). */
export type TransactionKind = 'act' | 'authentication' | 'activity';

/** The statements of each transaction, in the order sent (`begin` to `commit` or `rollback`); a statement outside any is a group of its own. */
export function transactionsOf(statements: readonly SentStatement[]): SentStatement[][] {
  const groups: SentStatement[][] = [];
  let open: SentStatement[] | undefined;
  for (const each of statements) {
    if (/^begin\b/.test(each.shape)) {
      open = [each];
      groups.push(open);
      continue;
    }
    if (open === undefined) {
      groups.push([each]);
      continue;
    }
    open.push(each);
    if (/^(commit|rollback|end)\b/.test(each.shape)) open = undefined;
  }
  return groups;
}

export function kindOf(group: readonly SentStatement[]): TransactionKind {
  const text = group.map((each) => each.shape).join(' ; ');
  if (
    /update session set last_activity_at|from session where id = \? for no key update/.test(text)
  ) {
    return 'activity';
  }
  if (text.includes('session_by_token_hash')) return 'authentication';
  return 'act';
}

export interface StatementCounts {
  /** Every statement the login sent, the incidental activity write included. */
  readonly total: number;
  /** The act's own transaction or transactions, `begin` and `commit` counted. */
  readonly act: number;
  readonly authentication: number;
  /** The incidental session write (the lock, the update, the transaction around them), counted apart. */
  readonly activity: number;
  /** Total less the incidental session write: what the request itself costs. */
  readonly withoutActivity: number;
}

export function countsOf(statements: readonly SentStatement[]): StatementCounts {
  const sizes: Record<TransactionKind, number> = { act: 0, authentication: 0, activity: 0 };
  for (const group of transactionsOf(statements)) sizes[kindOf(group)] += group.length;
  return {
    total: statements.length,
    act: sizes.act,
    authentication: sizes.authentication,
    activity: sizes.activity,
    withoutActivity: statements.length - sizes.activity,
  };
}

export const describeCounts = (counts: StatementCounts): string =>
  `${String(counts.total)} statements (act ${String(counts.act)}, authentication ${String(counts.authentication)}, incidental session write ${String(counts.activity)}; without it ${String(counts.withoutActivity)})`;

// ---- individual samples -----------------------------------------------------------------------------------------------

/** The milliseconds each call of `work` took, one by one, in the order made. Nothing is dropped, averaged or retried. */
export async function sampled(
  count: number,
  work: (index: number) => Promise<unknown>,
): Promise<number[]> {
  const times: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const started = performance.now();
    await work(index);
    times.push(performance.now() - started);
  }
  return times;
}

const round = (value: number): number => Math.round(value * 10) / 10;

/**
 * The samples as they were taken, with the limit they are read against. **No percentile is computed**: the target is a 95th percentile (OBSERVABILITY_AND_RECOVERY.md section 5.1), which a handful of observations
 * cannot establish, so what is printed is each observation, the least and the greatest, and whether each is under the limit.
 */
export function describeSamples(name: string, times: readonly number[], limitMs: number): string {
  const ordered = [...times].toSorted((a, b) => a - b);
  const over = times.filter((each) => each >= limitMs).length;
  return `${name}: ${times.map((each) => round(each).toFixed(1)).join(', ')} ms (n = ${String(times.length)}, no percentile; least ${round(ordered[0] ?? Number.NaN).toFixed(1)}, greatest ${round(ordered.at(-1) ?? Number.NaN).toFixed(1)}; ${String(over)} of ${String(times.length)} at or over the ${String(limitMs / 1000)} s limit)`;
}

// ---- the real plans ------------------------------------------------------------------------------------------------------

export interface PlanReplay {
  /** What `auto_explain` delivered, one entry for each statement it explained (nested ones included), or the top-level `EXPLAIN` text where it could not be loaded. */
  readonly plans: readonly string[];
  /** Whether the statements a function runs inside were explained (`auto_explain` loaded). */
  readonly nested: boolean;
  /** Why not, where they were not. */
  readonly why?: string;
}

const AUTO_EXPLAIN = [
  'auto_explain.log_min_duration = 0',
  'auto_explain.log_analyze = on',
  'auto_explain.log_buffers = on',
  'auto_explain.log_timing = off',
  'auto_explain.log_nested_statements = on',
  'auto_explain.log_level = notice',
  'auto_explain.log_format = text',
] as const;

/**
 * Replays one transaction of a captured request, read-only and rolled back, as the application's login, and returns the plans of what it ran. `seqScan: false` turns sequential scans off for the session
 * (`enable_seqscan`), so that a statement whose plan is a sequential scan beside an index that could serve it shows the index, and one with no index that serves shows the scan at a huge cost: a way to
 * see which access paths exist when the data set is too small for the planner to want them.
 */
export async function replayedPlans(
  database: TestDatabase,
  transaction: readonly SentStatement[],
  options: { readonly seqScan: boolean },
): Promise<PlanReplay> {
  const client = clientFor(database.urlFor('postgres'), { connectionTimeoutMillis: 5_000 });
  client.on('error', () => undefined);
  await client.connect();
  const plans: string[] = [];
  client.on('notice', (notice) => {
    if (notice.message !== undefined) plans.push(notice.message);
  });
  let nested = true;
  let why: string | undefined;
  try {
    try {
      await client.query(`load 'auto_explain'`);
      for (const setting of AUTO_EXPLAIN) await client.query(`set ${setting}`);
      // The parameters of a statement are never written into a plan (PostgreSQL 16 and later; earlier servers do not have the setting).
      await client.query('set auto_explain.log_parameter_max_length = 0').catch(() => undefined);
    } catch (failure) {
      nested = false;
      why = failure instanceof Error ? failure.message : 'auto_explain could not be loaded';
    }
    await client.query(`set role ${API_RUNTIME_ROLE}`);
    if (!options.seqScan) await client.query('set enable_seqscan = off');
    plans.length = 0;
    for (const statement of transaction) {
      if (/^(commit|end)\b/.test(statement.shape)) {
        await client.query('rollback');
        continue;
      }
      if (
        !nested &&
        /^select\b/.test(statement.shape) &&
        !statement.shape.includes('set_config(')
      ) {
        const explained = await client.query<{ 'QUERY PLAN': string }>(
          `explain (analyze, buffers) ${statement.text}`,
          [...statement.values],
        );
        plans.push(
          `duration: 0 ms  plan:\nQuery Text: ${statement.text}\n${explained.rows.map((row) => row['QUERY PLAN']).join('\n')}`,
        );
        continue;
      }
      await client.query(
        statement.values.length === 0
          ? statement.text
          : { text: statement.text, values: [...statement.values] },
      );
    }
    return { plans: [...plans], nested, ...(why === undefined ? {} : { why }) };
  } finally {
    await client.query('rollback').catch(() => undefined);
    await client.end();
  }
}

export interface PlanNode {
  readonly kind: string;
  readonly index: string | undefined;
  readonly relation: string | undefined;
  readonly estimated: number;
  readonly actual: number | undefined;
  readonly loops: number | undefined;
  removed: number | undefined;
  buffers: string | undefined;
}

export interface PlanSummary {
  readonly query: string;
  readonly milliseconds: number;
  readonly nodes: PlanNode[];
}

const NODE =
  /^\s*(?:->\s+)?([A-Z][A-Za-z ]*?)(?: using (\S+))?(?: on (\S+))?(?: (\S+))?\s+\(cost=[\d.]+\.\.[\d.]+ rows=(\d+) width=\d+\)(?: \(actual(?: time=[\d.]+\.\.[\d.]+)? rows=([\d.]+) loops=(\d+)\))?/;

/** What one `auto_explain` message says: the statement, its time and each node with its estimated and actual rows, loops, rows removed by a filter and buffers. */
export function summarisePlan(message: string): PlanSummary | undefined {
  const lines = message.split('\n');
  const header = /^duration: ([\d.]+) ms/.exec(lines[0] ?? '');
  const firstNode = lines.findIndex((line) => line.includes('(cost='));
  if (header === null || firstNode < 0) return undefined;
  const query = lines
    .slice(1, firstNode)
    .join(' ')
    .replace(/^Query Text:\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const nodes: PlanNode[] = [];
  for (const line of lines.slice(firstNode)) {
    const found = NODE.exec(line);
    if (found !== null) {
      const alias = found[4];
      nodes.push({
        kind: (found[1] ?? '').trim(),
        index: found[2],
        relation:
          found[3] === undefined
            ? undefined
            : `${found[3]}${alias === undefined ? '' : ` ${alias}`}`,
        estimated: Number(found[5]),
        actual: found[6] === undefined ? undefined : Number(found[6]),
        loops: found[7] === undefined ? undefined : Number(found[7]),
        removed: undefined,
        buffers: undefined,
      });
      continue;
    }
    const last = nodes.at(-1);
    if (last === undefined) continue;
    const removed = /Rows Removed by (?:Join )?Filter: (\d+)/.exec(line);
    if (removed !== null) last.removed = (last.removed ?? 0) + Number(removed[1]);
    const buffers = /^\s*Buffers: (.*)$/.exec(line);
    if (buffers !== null && last.buffers === undefined) last.buffers = buffers[1];
  }
  return { query, milliseconds: Number(header[1]), nodes };
}

export interface StatementPlan {
  readonly query: string;
  readonly executions: number;
  readonly totalMilliseconds: number;
  /** The nodes of the first execution: what the plan is. */
  readonly nodes: readonly PlanNode[];
}

/** The plans grouped by statement (a function's inner statement runs once for each row it is asked about), the dearest first. */
export function planStatements(plans: readonly string[]): StatementPlan[] {
  const grouped = new Map<string, { first: PlanSummary; executions: number; total: number }>();
  for (const message of plans) {
    const summary = summarisePlan(message);
    if (summary === undefined || summary.query.includes('set_config(')) continue;
    const key = summary.query.toLowerCase().slice(0, 400);
    const known = grouped.get(key);
    if (known === undefined)
      grouped.set(key, { first: summary, executions: 1, total: summary.milliseconds });
    else {
      known.executions += 1;
      known.total += summary.milliseconds;
    }
  }
  return [...grouped.values()]
    .map((entry) => ({
      query: entry.first.query,
      executions: entry.executions,
      totalMilliseconds: entry.total,
      nodes: entry.first.nodes,
    }))
    .toSorted((a, b) => b.totalMilliseconds - a.totalMilliseconds);
}

/** The plans as lines of a report: each statement with its executions and total time, and the nodes that read a relation (kind, index, rows estimated then actual, loops, rows a filter removed, buffers). */
export function describePlans(plans: readonly string[], limit = 10): string[] {
  const lines: string[] = [];
  for (const statement of planStatements(plans).slice(0, limit)) {
    lines.push(
      `  ${String(statement.executions)} x ${statement.totalMilliseconds.toFixed(2)} ms  ${statement.query.slice(0, 150)}`,
    );
    for (const node of statement.nodes.filter((each) => each.kind.includes('Scan')).slice(0, 6)) {
      lines.push(
        `      ${node.kind}${node.index === undefined ? '' : ` using ${node.index}`}${node.relation === undefined ? '' : ` on ${node.relation}`}: rows est ${String(node.estimated)}, actual ${node.actual === undefined ? '?' : String(node.actual)}, loops ${node.loops === undefined ? '?' : String(node.loops)}${node.removed === undefined ? '' : `, removed by filter ${String(node.removed)}`}${node.buffers === undefined ? '' : `, buffers ${node.buffers}`}`,
      );
    }
  }
  return lines;
}

/**
 * Where the full plan text goes when `MELARC_PLANS_OUT` names a file: appended, with the read it belongs to, **one plan for each distinct statement** with how many times it ran and the time of all its runs (a function's inner
 * statement runs once for each row it is asked about, thousands of times for one request). Never written into the repository by default.
 */
export function keepPlans(title: string, replay: PlanReplay, pass: string): void {
  const path = process.env.MELARC_PLANS_OUT;
  if (path === undefined || path.trim() === '') return;
  const groups = new Map<string, { executions: number; milliseconds: number; text: string }>();
  for (const message of replay.plans) {
    const summary = summarisePlan(message);
    const key =
      summary === undefined ? message.slice(0, 200) : summary.query.toLowerCase().slice(0, 400);
    const known = groups.get(key);
    if (known === undefined) {
      groups.set(key, { executions: 1, milliseconds: summary?.milliseconds ?? 0, text: message });
    } else {
      known.executions += 1;
      known.milliseconds += summary?.milliseconds ?? 0;
    }
  }
  const written = [...groups.values()]
    .toSorted((a, b) => b.milliseconds - a.milliseconds)
    .map(
      (group) =>
        `--- ran ${String(group.executions)} time(s), ${group.milliseconds.toFixed(2)} ms in all; the plan of the first run:\n${group.text}`,
    );
  appendFileSync(
    path.trim(),
    `\n===== ${title} (${pass}; nested statements ${replay.nested ? 'explained' : `NOT explained: ${replay.why ?? ''}`}; ${String(replay.plans.length)} statements explained, ${String(groups.size)} distinct) =====\n${written.join('\n\n')}\n`,
  );
}

/** A whole number from the environment, with a default; a value that is not one stops the file at its start and says so. */
export function numberFromEnvironment(name: string, otherwise: number): number {
  const raw = process.env[name]?.trim();
  if (raw === undefined || raw === '') return otherwise;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} is "${raw}": a whole number, zero or more`);
  }
  return value;
}
