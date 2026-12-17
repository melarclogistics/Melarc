/**
 * The lookup's kind of the calls before departure (SLICE-002, task B10; Round 6 section 6.2; `AC-SLICE-002-74`): a parcel found by the recipient's name, the order's reference or an exact telephone number,
 * under the key of the queue's list and in the hubs of its grant, within a delivery run and a hub where one is chosen. **Every parcel that shares a number is answered** (a bound of its own, and a mark where more share it: the queue's
 * `same_number_as` lists every one), so that the officer chooses the parcel; the platform masks the number, and no word of the answer carries one.
 */
import { sql } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import type {
  LookupHit,
  LookupQuery,
  RecordLookupSource,
} from '../platform/domain-ports/record-lookup.port.js';
import { strategyOf, wordPrefixPatterns } from '../platform/lookup/lookup-query.js';
import { maskNumbers } from './recipient-queue.js';

/** The most parcels one number answers: every parcel of a shared number, well beyond any that one number holds in a hub. */
export const RECIPIENTS_OF_A_NUMBER = 50;

interface CallRow {
  readonly order_id: string;
  readonly responsible_hub_id: string;
  readonly order_code: string;
  readonly recipient_name: string | null;
  readonly confirmation_state: string;
  readonly committed_date: string | null;
}

async function searchCalls(
  handle: TransactionHandle,
  query: LookupQuery,
  limit: number,
): Promise<readonly LookupHit[]> {
  const strategy = strategyOf(query);
  const [start, word] = strategy === 'name' ? wordPrefixPatterns(query.text) : [null, null];
  const result = await transactionOf(handle).execute(sql`
    select order_id, responsible_hub_id, order_code, recipient_name, confirmation_state, committed_date::text as committed_date
      from melarc.search_recipient_calls(
        ${strategy === 'code' ? query.code : null}::text, ${strategy === 'phone' ? query.phone : null}::text, ${start}::text, ${word}::text,
        ${query.deliveryRunId ?? null}::uuid, ${query.hubId ?? null}::uuid, ${Math.min(limit, RECIPIENTS_OF_A_NUMBER + 1)}::integer)`);
  const phone = strategy === 'phone' ? query.phone : undefined;
  return (result.rows as unknown as CallRow[]).map((row) => ({
    id: row.order_id,
    code: row.order_code,
    title: maskNumbers(row.recipient_name ?? row.order_code),
    state: row.confirmation_state,
    hubId: row.responsible_hub_id,
    ...(row.committed_date === null ? {} : { serviceDate: row.committed_date }),
    ...(phone === undefined ? {} : { matchedPhone: phone }),
  }));
}

export function recipientRecordLookupSources(): readonly RecordLookupSource[] {
  return [
    {
      kind: 'RECIPIENT_CONFIRMATION',
      readKey: 'dispatch.read',
      // A code is this kind's where it is an order's reference (`ACC-OR-XXXXXX`); other codes name other records.
      answers: (query) => strategyOf(query) !== 'code' || query.codeType === 'OR',
      limitFor: (query) => (strategyOf(query) === 'phone' ? RECIPIENTS_OF_A_NUMBER : undefined),
      search: searchCalls,
    },
  ];
}
