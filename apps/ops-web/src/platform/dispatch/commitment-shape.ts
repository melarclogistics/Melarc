import { calendarDateOf } from '../pickup/pickup-shape';
import { instantOf, isOneOf, isRecord, uuidOf } from '../staff/staff-shape';

/**
 * What the screen of an order's promised days (SLICE-002, E5, R8) believes of an answer, judged member by member before anything is drawn, as the other dispatch screens' are
 * (`confirmation-shape.ts`). The types are the contract's, narrowed to what the screen reads, and `test/dispatch-commitment-contract.test.ts` holds each enumeration below to the contract, both ways.
 *
 * **The history is whole, oldest first, with the promise in force last**, and the judge refuses what is not that: a promise lacking a member (the contract requires each, a null where there is nothing),
 * a value outside an enumeration, a day that is not a day, a number of promise that is not in the order they were made in, and a history with no promise in force, two, or one that is not the last. The
 * one act of the page (moving the day) is offered on the promise in force, so it is never read from a field that a proxy or a newer server could have dropped. **The identifier of the officer who approved
 * a revision has no place here** (`approved_by_staff_id`): an identifier is not a name, and no screen draws it.
 */
export const COMMITMENT_REASONS = [
  'CUSTOMER_DEFERRED',
  'SENDER_SCHEDULED',
  'CORRIDOR_SCHEDULE',
  'MELARC_DELAY',
  'CONTACT_UNSUCCESSFUL',
] as const;
export type CommitmentReason = (typeof COMMITMENT_REASONS)[number];

export const COMMITMENT_PARTIES = ['SENDER', 'RECIPIENT', 'MELARC', 'SYSTEM'] as const;
export type CommitmentParty = (typeof COMMITMENT_PARTIES)[number];

/** The reasons an officer states (the contract's `DeliveryCommitmentRevision`): **`CONTACT_UNSUCCESSFUL` is the system's alone, set when nobody was reached, and is never offered.** */
export const REVISION_REASONS = [
  'CUSTOMER_DEFERRED',
  'SENDER_SCHEDULED',
  'CORRIDOR_SCHEDULE',
  'MELARC_DELAY',
] as const;
export type RevisionReason = (typeof REVISION_REASONS)[number];

/** The parties an officer states: **the system is never one of them.** */
export const REVISION_PARTIES = ['SENDER', 'RECIPIENT', 'MELARC'] as const;
export type RevisionParty = (typeof REVISION_PARTIES)[number];

/** One promise as the screen reads it: the days, who asked and why, and when it was recorded and replaced. A `null` reason or party is the first promise's: nobody asked. */
export interface CommitmentView {
  readonly id: string;
  /** Its place in the order of promises, as the API numbers it: 1 for the first. */
  readonly sequence: number;
  /** The day ordinary service gave, kept as it was on every promise. */
  readonly default_date: string;
  /** The day the sender or the recipient asked for, where one did. */
  readonly requested_date: string | null;
  /** The day Melarc promised. */
  readonly committed_date: string;
  readonly change_reason_code: CommitmentReason | null;
  readonly requested_by_party: CommitmentParty | null;
  readonly created_at: string;
  /** When a later promise replaced it. **Null for the promise in force.** */
  readonly superseded_at: string | null;
}

/** Every promise an order has carried, oldest first. Empty for an order that holds none (one made before promises were kept). */
export interface CommitmentHistoryView {
  readonly items: readonly CommitmentView[];
}

/**
 * What a revision answers, **as it was recorded**: the new promise, the day it replaced, the first day and whether the confirmation of the old day was reset. **It is not the promise in force now**: a retry
 * of a move that was done is answered with the promise as it stands (the contract's own account of a retry), so that a move a later move has replaced comes back with `superseded_at` filled in. `in_force` says
 * which it is; a page that tells the officer what the order is promised for reads the history for it and never takes it from here.
 */
export interface RevisedView {
  readonly commitment: CommitmentView;
  readonly previous_committed_date: string;
  readonly original_committed_date: string;
  readonly confirmation_reset: boolean;
  /** The promise this move made is still the one in force. False for the replay of a move that a later move has since replaced: the first move succeeded, and it is no longer the day. */
  readonly in_force: boolean;
}

/**
 * A member that is `null` or a judged value; `undefined` for a value that is neither. **A member that is absent is neither**: the contract requires every member of a promise and gives `null` where there is
 * nothing, so an absent one is refused by its own judge, and `test/dispatch-commitment-contract.test.ts` holds that to the contract's list of required members, member by member.
 */
const nullable = <T>(
  value: unknown,
  judge: (value: unknown) => T | undefined,
): T | null | undefined => (value === null ? null : judge(value));

function parseCommitment(body: unknown): CommitmentView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const { sequence } = body;
  const defaultDate = calendarDateOf(body.default_date);
  const requested = nullable(body.requested_date, calendarDateOf);
  const committed = calendarDateOf(body.committed_date);
  const reason = nullable(body.change_reason_code, (value) =>
    isOneOf(COMMITMENT_REASONS, value) ? value : undefined,
  );
  const party = nullable(body.requested_by_party, (value) =>
    isOneOf(COMMITMENT_PARTIES, value) ? value : undefined,
  );
  // The officer who approved is judged to be an identifier or nothing and is then let go: it is kept nowhere.
  const approver = nullable(body.approved_by_staff_id, uuidOf);
  const created = instantOf(body.created_at);
  const superseded = nullable(body.superseded_at, instantOf);
  if (
    id === undefined ||
    typeof sequence !== 'number' ||
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    defaultDate === undefined ||
    requested === undefined ||
    committed === undefined ||
    reason === undefined ||
    party === undefined ||
    approver === undefined ||
    created === undefined ||
    superseded === undefined
  ) {
    return undefined;
  }
  return {
    id,
    sequence,
    default_date: defaultDate,
    requested_date: requested,
    committed_date: committed,
    change_reason_code: reason,
    requested_by_party: party,
    created_at: created,
    superseded_at: superseded,
  };
}

/**
 * `listDeliveryCommitments`: the whole history of an order's promises. **Refused whole** unless the list is whole (`next_page_token` is null, as the contract makes it), every promise is the API's, the
 * numbers rise in the order they were made in, and, for a history that is not empty, **the last promise is the one in force and no other is**.
 */
export function parseCommitmentList(body: unknown): CommitmentHistoryView | undefined {
  if (!isRecord(body)) return undefined;
  if (body.next_page_token !== null || !Array.isArray(body.items)) return undefined;
  // No ceiling on the number of promises: the contract gives none, the list is whole by its own rule (`next_page_token` is null), and what is judged is every promise and the one in force, not the length.
  const entries: readonly unknown[] = body.items;
  const items: CommitmentView[] = [];
  for (const entry of entries) {
    const item = parseCommitment(entry);
    if (item === undefined) return undefined;
    const before = items.at(-1);
    if (before !== undefined && item.sequence <= before.sequence) return undefined;
    items.push(item);
  }
  const inForce = (index: number): boolean => items[index]?.superseded_at === null;
  const lastIndex = items.length - 1;
  for (let index = 0; index <= lastIndex; index += 1) {
    if (inForce(index) !== (index === lastIndex)) return undefined;
  }
  return { items };
}

/**
 * `reviseDeliveryCommitment`: the promise it made, which is not the first, and the days before it, **as recorded**. The promise is in force when the answer is the first one the move gets, and **is already
 * replaced when a retry of the same move is answered after a later move** (the API answers a retry with the promise as it is read now, so `superseded_at` is filled in): that is a move that succeeded,
 * and the judge says so (`in_force`) and refuses nothing for it. Anything that is not a promise the way `listDeliveryCommitments` gives one, or is the first promise, is not the answer to a revision.
 * "Exactly one promise is in force, the last" is the history's rule (`parseCommitmentList`) and is held there.
 */
export function parseRevised(body: unknown): RevisedView | undefined {
  if (!isRecord(body)) return undefined;
  const commitment = parseCommitment(body.commitment);
  const previous = calendarDateOf(body.previous_committed_date);
  const original = calendarDateOf(body.original_committed_date);
  if (
    commitment === undefined ||
    previous === undefined ||
    original === undefined ||
    typeof body.confirmation_reset !== 'boolean' ||
    commitment.sequence < 2
  ) {
    return undefined;
  }
  return {
    commitment,
    previous_committed_date: previous,
    original_committed_date: original,
    confirmation_reset: body.confirmation_reset,
    in_force: commitment.superseded_at === null,
  };
}
