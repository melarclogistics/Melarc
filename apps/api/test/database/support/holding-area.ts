import { randomUUID } from 'node:crypto';

import { expect } from 'vitest';

import type { DeliveryDayEnd } from '../../../src/platform/delivery/day-end/delivery-day-end.js';
import type { TestResponse } from '../../../src/test-support/test-client.js';
import { API, OPS, type Actor } from './staff-routes.js';
import type { VendorRoutes } from './vendor-routes.js';

/**
 * What the holding area's tests share (SLICE-002, tasks B9, B2 and B3): the calls and reads an officer or a rider makes, the lane's clock, and **days that
 * pass made by moving a parcel's own history back** (calls, versions, promises, notices), in the test database alone. No setting and no clock of the
 * platform is moved.
 */

export type Caller = Pick<Actor, 'client'>;

export const noAnswer = { outcome: 'unreachable', reason_code: 'NO_ANSWER' } as const;

export interface Held {
  readonly order_id: string;
  readonly category: string;
  readonly confirmation_state: string;
  readonly held_since: string | null;
  readonly age_days: number | null;
  readonly failed_days: number;
  readonly contact_owner: string | null;
  readonly committed_date: string | null;
  readonly follow_up: { purpose: string; follow_up_date: string | null } | null;
  readonly extension_expires_on: string | null;
  readonly next_step: string;
  readonly issue?: string | null;
  readonly senior_review?: { reason_code: string; opened_at: string } | null;
  readonly review_on?: string | null;
  readonly extension_date_limit?: string | null;
  /** The server's decision on the one extension for the caller who read the list (Batch 13, A2). */
  readonly extension_offer: {
    readonly can_grant: boolean;
    readonly blocked_by: string | null;
    readonly review_on_if_granted: string | null;
    readonly delivery_window_ends_on: string | null;
    readonly delivery_date_limit_if_granted: string | null;
  };
}

export const ruleOf = (response: TestResponse): string | undefined =>
  (response.json() as { details?: { rule?: string } }).details?.rule;
export const codeOf = (response: TestResponse): string =>
  (response.json() as { code: string }).code;

/** A post as a browser makes it: staff send the portal's origin, a rider none. A Vendor's caller states its own. */
export const post = (
  caller: Caller,
  path: string,
  body: Record<string, unknown>,
  origin: string | null = 'identity' in caller ? OPS : null,
): Promise<TestResponse> =>
  caller.client.post(`${API}${path}`, body, {
    ...(origin === null ? {} : { origin }),
    headers: { 'Idempotency-Key': randomUUID() },
  });

export function holdingArea(parts: {
  readonly routes: VendorRoutes;
  readonly officer: Actor;
  /**
   * More officers whose sessions read the version a call names, **in turn with the first**: a session is allowed 120 requests a minute, and a file that makes a call after call reads the record once for each, so that a
   * file of many calls gives the sessions that read as well as the ones that call. A file that makes few passes none, and the first officer reads alone as it always did.
   */
  readonly readers?: readonly Actor[];
  readonly lane: DeliveryDayEnd;
}) {
  const { routes, officer, lane } = parts;
  const readers = [officer, ...(parts.readers ?? [])];
  let reading = 0;
  const nextReader = (): Actor => {
    const found = readers[reading % readers.length];
    reading += 1;
    return found ?? officer;
  };
  const rows = <T extends object>(text: string, values: unknown[] = []) =>
    routes.rows<T>(text, values);

  const versionOf = async (order: string): Promise<string> =>
    (
      (await nextReader().client.get(`${API}/orders/${order}/confirmation`)).json() as {
        contact_version: string;
      }
    ).contact_version;

  /** A call on the parcel as it stands now. */
  const call = async (
    caller: Caller,
    order: string,
    body: Record<string, unknown>,
  ): Promise<TestResponse> =>
    post(caller, `/orders/${order}/confirmation/attempts`, {
      contact_version: await versionOf(order),
      ...body,
    });

  /** Moves a parcel's own history back by whole days: what those days passing would have left. */
  async function age(order: string, count: number): Promise<void> {
    await routes.admin.query('begin');
    try {
      await routes.admin.query('set local session_replication_role = replica');
      const back = `interval '${String(count)} days'`;
      for (const statement of [
        `update recipient_contact_attempt set performed_at = performed_at - ${back} where order_id = $1`,
        `update recipient_contact_version set committed_date = committed_date - ${String(count)}, created_at = created_at - ${back} where order_id = $1`,
        `update delivery_commitment set committed_date = committed_date - ${String(count)}, default_date = default_date - ${String(count)}, created_at = created_at - ${back}, superseded_at = superseded_at - ${back} where order_id = $1`,
        `update vendor_contact_notice set decided_at = decided_at - ${back}, service_date = service_date - ${String(count)},
           cause_key = case when kind = 'PARCEL_HELD_STATUS' then (cause_key::date - ${String(count)})::text
             -- A request or a reminder is kept once for its hold, named by the instant it began (and a day or a number after it): the hold moved, so does its name.
             when cause_key ~ '^[0-9]{4}-' then (split_part(cause_key, '|', 1)::timestamptz - ${back})::text || coalesce(substring(cause_key from '[|].*'), '')
             else cause_key end where order_id = $1`,
        `update vendor_contact_notice set facts = jsonb_set(facts, '{held_since}', to_jsonb(((facts ->> 'held_since')::date - ${String(count)})::text)) where order_id = $1 and facts ? 'held_since'`,
        `update recipient_escalation set escalated_at = escalated_at - ${back} where order_id = $1`,
        `update recipient_confirmation set escalated_at = escalated_at - ${back} where order_id = $1`,
        `update recipient_hold_extension set expires_on = expires_on - ${String(count)}, original_deadline = original_deadline - ${String(count)}, approved_at = approved_at - ${back}, delivery_date_limit = delivery_date_limit - ${String(count)} where order_id = $1`,
        `update vendor_hold_instruction set recorded_at = recorded_at - ${back} where order_id = $1`,
        `update contact_instruction set recorded_at = recorded_at - ${back}, applied_at = applied_at - ${back} where order_id = $1`,
        `update order_contact set recorded_at = recorded_at - ${back} where order_id = $1`,
      ]) {
        await routes.admin.query(statement, [order]);
      }
      await routes.admin.query('commit');
    } catch (error) {
      await routes.admin.query('rollback');
      throw error;
    }
  }

  /** The holding area's clock, to the end of its cycle. */
  async function tick(): Promise<void> {
    for (let round = 0; round < 100; round += 1) {
      const page = await lane.runHoldClock();
      expect(page.failed).toBe(0);
      expect(page.busy).toBe(false);
      if (!page.more) return;
    }
    throw new Error('the clock did not reach the end of its cycle');
  }

  /** The holding area as an officer reads it (the parts' officer unless another reader is named), every page: full pages by default, so that looking a parcel up does not spend the session's request limit. */
  async function holding(pageSize = 100, reader: Caller = officer): Promise<Held[]> {
    const found: Held[] = [];
    let token = '';
    do {
      const response = await reader.client.get(
        `${API}/held-parcels?page_size=${String(pageSize)}${token}`,
      );
      expect(response.status, response.text).toBe(200);
      const page = response.json() as { items: Held[]; next_page_token: string | null };
      found.push(...page.items);
      token = page.next_page_token === null ? '' : `&page_token=${page.next_page_token}`;
    } while (token !== '');
    return found;
  }

  /** A day the clock queued past a Sunday is brought to today, so that a call made today is a call about that day, whatever the weekday. */
  async function toToday(order: string): Promise<void> {
    await routes.admin.query('set session_replication_role = replica');
    try {
      const today = `(clock_timestamp() at time zone 'Africa/Accra')::date`;
      await routes.admin.query(
        `update delivery_commitment set committed_date = ${today} where order_id = $1 and superseded_at is null and committed_date > ${today}`,
        [order],
      );
      await routes.admin.query(
        `update recipient_contact_version set committed_date = ${today} where order_id = $1 and committed_date > ${today}
            and generation = (select max(generation) from recipient_contact_version where order_id = $1)`,
        [order],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
  }

  /**
   * Two days on which the recipient was not reached, as the holding area counts them (round 5 section 5.1: the sender is asked for help after the second): the second call is on the day the clock
   * queued. The parcel's hold is two days old afterwards.
   */
  async function unreachedTwoDays(order: string, caller: Caller = officer): Promise<void> {
    for (let day = 0; day < 2; day += 1) {
      if (day > 0) await toToday(order);
      const answer = await call(caller, order, noAnswer);
      expect(answer.status, answer.text).toBe(201);
      await age(order, 1);
      await tick();
    }
  }

  return {
    rows,
    call,
    age,
    toToday,
    unreachedTwoDays,
    tick,
    holding,
    listed: async (order: string, reader: Caller = officer): Promise<Held | undefined> =>
      (await holding(100, reader)).find((item) => item.order_id === order),
    stateOf: async (order: string): Promise<string> =>
      (
        await rows<{ state: string }>(
          `select state from recipient_confirmation where order_id = $1`,
          [order],
        )
      )[0]?.state ?? '',
    /** The notices of a parcel other than those of a change of its date or place. */
    noticesOf: (order: string) =>
      rows<{ kind: string; channels: string[] }>(
        `select kind, channels from vendor_contact_notice where order_id = $1 and kind <> 'ORDER_CHANGED' order by decided_at, kind`,
        [order],
      ),
  };
}
