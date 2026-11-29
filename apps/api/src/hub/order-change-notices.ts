import { sql } from 'drizzle-orm';

import type { transactionOf } from '../platform/database/transaction-handle.js';

/**
 * What became of the notices an approval wrote (Run K, the contract's `OrderTermsNotice`): shared by the change of terms and by the payer correction, which tell the sender and the recipient the same way. The database
 * reports the envelopes and the messages for the changes the caller may read (`melarc.order_change_notices`) and never a destination, a text or a code; this file turns them into the words of the contract.
 */

/** What became of one notice of an approved change (the contract's `OrderTermsNotice`): never a number, a text or a code. */
export interface OrderTermsNotice {
  readonly audience: 'SENDER' | 'RECIPIENT';
  readonly channel: 'SMS' | 'FEED' | null;
  readonly outcome: 'WAITING' | 'SENT' | 'DELIVERED' | 'HELD' | 'FAILED';
  readonly held_reason: string | null;
}

/** A row of `melarc.order_change_notices`: an envelope that tells a party, with one of the messages it made (none, until the lane has relayed it). */
export interface NoticeRow {
  readonly change_id: string;
  readonly event_type: string;
  readonly relay_state: string;
  readonly audience: string | null;
  readonly state: string | null;
  readonly suppression_reason: string | null;
}

/** The two events that tell the recipient (a repricing that moved the recipient's portion, and an approved payer correction that did): every other envelope that tells anybody tells the sender. */
const RECIPIENT_EVENTS: readonly string[] = [
  'order.terms.recipient_repriced',
  'order.payer.recipient_changed',
];

const NOTICE_OUTCOME: Readonly<Record<string, OrderTermsNotice['outcome']>> = {
  QUEUED: 'WAITING',
  LEASED: 'WAITING',
  RETRYABLE: 'WAITING',
  SENT: 'SENT',
  DELIVERED: 'DELIVERED',
  SUPPRESSED: 'HELD',
  FAILED: 'FAILED',
  EXPIRED: 'FAILED',
};

/**
 * The notices of each change, from the envelopes and the messages the database reports: a message says who it was for, over what and how it ended; an envelope the lane has not turned into messages yet is
 * waiting, and one the lane gave up on (dead-lettered) has failed; an envelope relayed with no message had nobody to tell and says nothing. A state this code does not know is shown as failed and never as sent.
 */
export function termsNoticesOf(rows: readonly NoticeRow[]): Map<string, OrderTermsNotice[]> {
  const byChange = new Map<string, OrderTermsNotice[]>();
  const add = (change: string, notice: OrderTermsNotice): void => {
    byChange.set(change, [...(byChange.get(change) ?? []), notice]);
  };
  for (const row of rows) {
    const recipient = RECIPIENT_EVENTS.includes(row.event_type);
    if (row.audience === null || row.state === null) {
      if (row.relay_state === 'RELAYED') continue;
      add(row.change_id, {
        audience: recipient ? 'RECIPIENT' : 'SENDER',
        channel: null,
        outcome: row.relay_state === 'DEAD' ? 'FAILED' : 'WAITING',
        held_reason: null,
      });
      continue;
    }
    const outcome = NOTICE_OUTCOME[row.state] ?? 'FAILED';
    add(row.change_id, {
      audience: row.audience === 'RECIPIENT' ? 'RECIPIENT' : 'SENDER',
      channel: row.audience === 'VENDOR_FEED' ? 'FEED' : 'SMS',
      outcome,
      held_reason: outcome === 'HELD' ? row.suppression_reason : null,
    });
  }
  return byChange;
}

/** What became of the notices of these changes or corrections (`melarc.order_change_notices`, which finds only the ones the caller may read): the states of the messages and never a number, a text or a code. */
export async function noticesOf(
  tx: ReturnType<typeof transactionOf>,
  ids: readonly string[],
): Promise<Map<string, OrderTermsNotice[]>> {
  if (ids.length === 0) return new Map();
  const list = ids.map((id) => sql`${id}::uuid`);
  const found = await tx.execute(
    sql`select change_id, event_type, relay_state, audience, state, suppression_reason from melarc.order_change_notices(array[${sql.join(list, sql`, `)}]::uuid[])`,
  );
  return termsNoticesOf(found.rows as unknown as NoticeRow[]);
}
