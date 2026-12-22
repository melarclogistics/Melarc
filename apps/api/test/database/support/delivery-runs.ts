import { randomUUID } from 'node:crypto';

import type pg from 'pg';

import { HUB_A } from './staff-routes.js';

/**
 * A delivery run arranged by the test as the database would hold it, for a test whose subject is not its creation: opened as a draft with its stops
 * (which the guards of migration 0203 hold for every writer), its rider set on the draft, released for calls where asked (task C4's act), and moved
 * to `DISPATCHED` with the triggers off, because no operation makes that move yet (task D2).
 */
export interface ArrangedRun {
  readonly id: string;
  readonly stops: readonly string[];
}

/**
 * A service day that has not begun, by the clock (Accra keeps UTC): a rider's calls on a draft end with its day (the repair pass of 15 December 2026,
 * the audit's M2), so a test of a rider's calls never gives its draft a day fixed in the past.
 */
export const comingDay = (ahead = 2): string =>
  new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);

const CODE_LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export const arrangedRunCode = (): string =>
  `ACC-DR-${Array.from({ length: 6 }, () => CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)]).join('')}`;

export async function arrangedDeliveryRun(
  admin: Pick<pg.Client, 'query'>,
  facts: {
    readonly orders: readonly string[];
    readonly hub?: string;
    readonly date?: string;
    readonly rider?: string | null;
    readonly released?: boolean;
    readonly state?: 'DRAFT' | 'DISPATCHED';
  },
): Promise<ArrangedRun> {
  const id = randomUUID();
  const hub = facts.hub ?? HUB_A;
  await admin.query(
    `insert into delivery_run (id, code, responsible_hub_id, service_date, created_by) values ($1, $2, $3, $4, $5)`,
    [id, arrangedRunCode(), hub, facts.date ?? '2026-11-03', randomUUID()],
  );
  const stops: string[] = [];
  for (const [index, order] of facts.orders.entries()) {
    const stop = randomUUID();
    await admin.query(
      `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, $5)`,
      [stop, id, order, hub, index + 1],
    );
    stops.push(stop);
  }
  if (facts.rider !== undefined && facts.rider !== null) {
    await admin.query(
      `update delivery_run set assigned_rider_id = $2, assigned_at = now() where id = $1`,
      [id, facts.rider],
    );
  }
  if (facts.released === true) {
    await admin.query(
      `update delivery_run set released_for_confirmation_at = now(), released_for_confirmation_by = $2 where id = $1`,
      [id, randomUUID()],
    );
  }
  if (facts.state === 'DISPATCHED') {
    await admin.query(`set session_replication_role = replica`);
    try {
      await admin.query(
        `update delivery_run set state = 'DISPATCHED', dispatched_at = now() where id = $1`,
        [id],
      );
    } finally {
      await admin.query(`reset session_replication_role`);
    }
  }
  return { id, stops };
}
