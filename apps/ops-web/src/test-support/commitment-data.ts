/**
 * The answers the screen of an order's promised days (SLICE-002, E5, R8: `/orders/{id}/delivery-commitment`) is tested against, **as data** (no response, no test runner: the browser tests build their stand-in on
 * them as well): **synthetic, in the shape the contract gives** (`DeliveryCommitmentList`, `DeliveryCommitment`, `DeliveryCommitmentRevised`). The days are the days of December 2026 (the 18th is a Friday), and
 * the promises are oldest first with the one in force last, as the API gives them.
 */
export const COMMITMENT_ORDER = '6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e';
export const COMMITMENT_HUB_ID = '7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
/** The identifier of the officer who approved a revision: **an identifier is not a name**, and no screen draws it. */
export const APPROVER_ID = '8d9e0f1a-2b3c-4d4e-8f5a-6b7c8d9e0f1a';

/** The version of the list as the API's `ETag` gives it, kept exactly as sent (the quotes are part of it). */
export const LIST_VERSION = 'c1';
export const NEXT_LIST_VERSION = 'c2';

/** An officer who reads the days promised, one who may also move a day, and the keys a link back needs. */
export const READ_KEYS = ['delivery.read'] as const;
export const REVISE_KEYS = ['delivery.read', 'delivery.commitment.revise'] as const;
export const REVISE_WITH_LINKS = [...REVISE_KEYS, 'dispatch.read', 'pricing.read'] as const;

/** The identifier of the nth promise of the order (1 to 9). */
export const promiseId = (sequence: number): string =>
  `c000000${String(sequence)}-0000-4000-8000-00000000000${String(sequence)}`;

/** One promise as the API gives it: by default the first, in force, with no reason and nobody who asked. */
export function promise(overrides: Record<string, unknown> = {}) {
  const sequence = (overrides.sequence as number | undefined) ?? 1;
  return {
    id: promiseId(sequence),
    sequence,
    default_date: '2026-12-18',
    requested_date: null,
    committed_date: '2026-12-18',
    change_reason_code: null,
    requested_by_party: null,
    approved_by_staff_id: null,
    created_at: '2026-12-15T10:00:00.000Z',
    superseded_at: null,
    ...overrides,
  };
}

/** The body of the list: every promise the order has carried, oldest first, whole. */
export const listBody = (items: readonly unknown[]) => ({ items, next_page_token: null });

/** An order promised once and never moved. */
export const ONE_PROMISE = [promise()];

/** An order whose first promise the recipient moved: the first is replaced, the second is in force. */
export const MOVED_ONCE = [
  promise({ superseded_at: '2026-12-16T09:30:00.000Z' }),
  promise({
    sequence: 2,
    requested_date: '2026-12-21',
    committed_date: '2026-12-21',
    change_reason_code: 'CUSTOMER_DEFERRED',
    requested_by_party: 'RECIPIENT',
    approved_by_staff_id: APPROVER_ID,
    created_at: '2026-12-16T09:30:00.000Z',
  }),
];

/** An order moved for every reason an officer states, and then by the system: the six promises, the last in force. */
export const FULL_HISTORY = [
  promise({ superseded_at: '2026-12-16T09:30:00.000Z' }),
  promise({
    sequence: 2,
    requested_date: '2026-12-21',
    committed_date: '2026-12-21',
    change_reason_code: 'CUSTOMER_DEFERRED',
    requested_by_party: 'RECIPIENT',
    approved_by_staff_id: APPROVER_ID,
    created_at: '2026-12-16T09:30:00.000Z',
    superseded_at: '2026-12-17T08:00:00.000Z',
  }),
  promise({
    sequence: 3,
    requested_date: '2026-12-22',
    committed_date: '2026-12-22',
    change_reason_code: 'SENDER_SCHEDULED',
    requested_by_party: 'SENDER',
    approved_by_staff_id: APPROVER_ID,
    created_at: '2026-12-17T08:00:00.000Z',
    superseded_at: '2026-12-17T14:15:00.000Z',
  }),
  promise({
    sequence: 4,
    committed_date: '2026-12-23',
    change_reason_code: 'CORRIDOR_SCHEDULE',
    requested_by_party: 'MELARC',
    approved_by_staff_id: APPROVER_ID,
    created_at: '2026-12-17T14:15:00.000Z',
    superseded_at: '2026-12-18T07:45:00.000Z',
  }),
  promise({
    sequence: 5,
    committed_date: '2026-12-24',
    change_reason_code: 'MELARC_DELAY',
    requested_by_party: 'MELARC',
    approved_by_staff_id: APPROVER_ID,
    created_at: '2026-12-18T07:45:00.000Z',
    superseded_at: '2026-12-18T18:00:00.000Z',
  }),
  promise({
    sequence: 6,
    committed_date: '2026-12-28',
    change_reason_code: 'CONTACT_UNSUCCESSFUL',
    requested_by_party: 'SYSTEM',
    created_at: '2026-12-18T18:00:00.000Z',
  }),
];

/** What a revision answers: the new promise (the third, in force), the day before it, the first day and whether the call that confirmed the old day was reset. */
export function revisedBody(overrides: Record<string, unknown> = {}) {
  return {
    commitment: promise({
      sequence: 3,
      requested_date: '2026-12-22',
      committed_date: '2026-12-22',
      change_reason_code: 'SENDER_SCHEDULED',
      requested_by_party: 'SENDER',
      approved_by_staff_id: APPROVER_ID,
      created_at: '2026-12-17T08:00:00.000Z',
    }),
    previous_committed_date: '2026-12-21',
    original_committed_date: '2026-12-18',
    confirmation_reset: true,
    ...overrides,
  };
}
