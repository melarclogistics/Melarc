import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { arrivedParcel, parcelFixture, KENTE_INTAKE_ID, uuid } from './receiving-fixture';

/**
 * What the tests of the order screens (S1.40) are made of: **answers the real API sent**, captured on 22 November 2026 from the API running on a disposable PostgreSQL database
 * (`test/fixtures/orders/*.json`; the `terms-change*` answers again on 19 December 2026, by `apps/api/test/database/terms-change-fixtures.db.test.ts`, which asserts them against the contract on every run and writes
 * them only when `MELARC_CAPTURE_TERMS_CHANGE_FIXTURES` names this folder), copied and changed by the test that needs another figure, never written from the contract by hand. A test that needs a vendor, a parcel or an order of
 * its own builds it from these, so that what a screen is shown in a test is what the API gives.
 */
const FIXTURES = resolve(import.meta.dirname, '../../test/fixtures/orders');

export function captured(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(FIXTURES, `${name}.json`), 'utf8')) as Record<
    string,
    unknown
  >;
}

/** A refusal as the API sent it (`{ status, body }` fixtures hold both). */
export function capturedRefusal(name: string): {
  readonly status: number;
  readonly body: Record<string, unknown>;
} {
  return captured(name) as { status: number; body: Record<string, unknown> };
}

/** What each payer pays of a price, in whole pesewas, as the API says it (`payer_allocation`). */
export interface Portions {
  readonly sender_minor: number;
  readonly recipient_minor: number;
}

interface SideOfAChange {
  price: { amount_minor: number; currency: string };
  price_delta?: { amount_minor: number; currency: string };
  payer_allocation: Portions;
  commercial_state: string;
}

/**
 * A captured change of terms with **another split of the price between the payers** (the review of Batch 11, finding D): the captured answers hold only a share of the recipient's (the sender paid nothing in
 * every one), so a test of a rise of the sender's own share, of a fall and of a share that stays starts from one of them and gives each side its portions. **The answer says one thing, as the judge reads it**
 * (`parseTermsChange`): the price of a side is the sum of its portions, the debit or credit is the proposal's price less the price in force, the notice follows the difference, a payer who owes something is
 * `PAYMENT_REQUIRED`, and the digest a checker names is another one, made of what the answer now says, so that two answers with other figures never share a digest. Nothing else of the answer is touched, and
 * `overrides` (an order, a day) are laid over it last. A function of a test: the shape is the API's, the figures are the test's.
 */
export function termsChangeWithShares(
  change: Record<string, unknown>,
  previous: Portions,
  proposed: Portions,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const copy = structuredClone(change) as Record<string, unknown> & {
    previous: SideOfAChange;
    proposed: SideOfAChange;
  };
  const total = (portions: Portions): number => portions.sender_minor + portions.recipient_minor;
  const state = (portions: Portions): string =>
    portions.sender_minor > 0 ? 'PAYMENT_REQUIRED' : 'NO_VENDOR_CHARGE';
  copy.previous = {
    ...copy.previous,
    price: { amount_minor: total(previous), currency: 'GHS' },
    payer_allocation: { ...previous },
    commercial_state: state(previous),
  };
  const delta = total(proposed) - total(previous);
  copy.proposed = {
    ...copy.proposed,
    price: { amount_minor: total(proposed), currency: 'GHS' },
    price_delta: { amount_minor: delta, currency: 'GHS' },
    payer_allocation: { ...proposed },
    commercial_state: state(proposed),
  };
  copy.notice_required = delta !== 0;
  copy.reviewed_terms = createHash('sha256')
    .update(
      JSON.stringify([copy.id, copy.kind, copy.new_committed_date, copy.previous, copy.proposed]),
    )
    .digest('hex');
  return { ...copy, ...overrides };
}

export const VENDOR_ID = KENTE_INTAKE_ID;
export const ORDER_ID = (captured('order') as { id: string }).id;
export const ORDER_CODE = (captured('order') as { code: string }).code;
export const EARLY_ORDER_ID = (captured('order-early') as { id: string }).id;
export const TOKEN = (captured('preview') as { terms_token: string }).terms_token;
export const NEW_TOKEN = 'f'.repeat(64);
export const ASSESSMENT = (captured('closure-exception') as { assessment_token: string })
  .assessment_token;
export const NEW_ASSESSMENT = '0'.repeat(63) + '1';

/** The parcels of a vendor with door photos, as the vendor's record lists them. */
export const PARCELS = [arrivedParcel(1), arrivedParcel(2), arrivedParcel(3)];
export const EXPECTED_PARCEL = parcelFixture(4);

export interface ProgressOverrides {
  readonly received?: number | null;
  readonly awaiting_arrival?: number;
  readonly needs_order?: number | null;
  readonly prepared?: number;
  readonly itemized?: number;
  readonly payment_required?: number;
  readonly missing?: number;
  readonly orders?: number;
  /** The parcels the officer is waiting on the vendor's details for (D-S7-12); the answers captured before it was built do not say it. */
  readonly waiting_for_vendor?: number | null;
}

export const progressOf = (overrides: ProgressOverrides = {}) => ({
  received: 3,
  awaiting_arrival: 0,
  needs_order: 2,
  prepared: 0,
  itemized: 1,
  payment_required: 0,
  missing: 0,
  orders: 1,
  ...overrides,
});

/** One row of the worklist of a vendor with door photos. */
export function parcelRow(
  n: number,
  workState: 'NEEDS_ORDER' | 'AWAITING_ARRIVAL' | 'PREPARED' | 'ITEMIZED' | 'MISSING',
  overrides: {
    order?: Record<string, unknown> | null;
    origin?: 'DOOR_PHOTO' | 'HUB_EXTRA';
    parcelState?: string;
    /** The mark of a parcel the officer is waiting on (D-S7-12), in the shape the API answered it. */
    waiting?: { readonly since: string; readonly note: string | null };
  } = {},
) {
  const parcel = n === 4 ? EXPECTED_PARCEL : (PARCELS[n - 1] ?? arrivedParcel(n));
  const hasOrder = workState === 'PREPARED' || workState === 'ITEMIZED';
  return {
    work_state: workState,
    reversed_order: null,
    parcel: {
      id: parcel.id,
      ordinal: n,
      origin: overrides.origin ?? 'DOOR_PHOTO',
      state:
        overrides.parcelState ??
        (workState === 'AWAITING_ARRIVAL'
          ? 'EXPECTED'
          : workState === 'MISSING'
            ? 'MISSING'
            : 'ARRIVED'),
      door_photo_evidence_id: parcel.photo_evidence_id,
      hub_photo_evidence_id: null,
      waiting_for_vendor: overrides.waiting ?? null,
    },
    order:
      overrides.order !== undefined
        ? overrides.order
        : hasOrder
          ? {
              id: ORDER_ID,
              code: ORDER_CODE,
              recipient_name: 'Ama Mensah',
              service_area: 'ACCRA_TEMA',
              size_class: 'SMALL',
              commercial_state: workState === 'ITEMIZED' ? 'NO_VENDOR_CHARGE' : null,
              confirmed: workState === 'ITEMIZED',
              payment_required: false,
            }
          : null,
  };
}

export function worklistOf(
  items: readonly unknown[],
  progress: ProgressOverrides = {},
  overrides: Record<string, unknown> = {},
) {
  return {
    intake_id: VENDOR_ID,
    intake_state: 'ITEMIZING',
    receiving_mode: 'PHOTO_CHECK_IN',
    progress: progressOf(progress),
    items: [...items],
    next_page_token: null,
    ...overrides,
  };
}

/** A row of the worklist of a vendor counted without photos: an order and no parcel. */
export const blindRow = (n: number, state: 'PREPARED' | 'ITEMIZED' = 'ITEMIZED') => ({
  work_state: state,
  parcel: null,
  reversed_order: null,
  order: {
    id: uuid(0x5a, n),
    code: `ACC-OR-${['2CD3FG', '4HJ5KM', '6NP7QR'][n - 1] ?? '8STVWX'}`,
    recipient_name: 'Ama Mensah',
    service_area: 'ACCRA_TEMA',
    size_class: 'SMALL',
    commercial_state: 'NO_VENDOR_CHARGE',
    confirmed: true,
    payment_required: false,
  },
});

/** The preview of an order, with the figures a test changes. */
export function termsOf(overrides: Record<string, unknown> = {}, total = 3500, token = TOKEN) {
  const base = structuredClone(captured('preview'));
  // Who pays adds up to the price in every answer: the sender's portion is as it was captured, and the recipient's is what is left of the total (a price of another figure would otherwise carry the captured portions).
  const payer = base.payer as {
    sender: { amount_minor: number };
    recipient: { amount_minor: number };
  };
  return {
    ...base,
    intake_id: VENDOR_ID,
    parcel_id: PARCELS[0]?.id ?? null,
    price: {
      total: { amount_minor: total, currency: 'GHS' },
      components: [
        { kind: 'SERVICE_AREA_BASE_FEE', amount: { amount_minor: total, currency: 'GHS' } },
      ],
    },
    payer: {
      ...payer,
      recipient: { ...payer.recipient, amount_minor: total - payer.sender.amount_minor },
    },
    terms_token: token,
    ...overrides,
  };
}

/** An order as `getOrder` answers it, early (a quote) or fixed. */
export function orderOf(
  kind: 'frozen' | 'early' | 'reversed' = 'frozen',
  overrides: Record<string, unknown> = {},
) {
  const name = kind === 'frozen' ? 'order' : kind === 'early' ? 'order-early' : 'order-reversed';
  return { ...structuredClone(captured(name)), ...overrides };
}

export function closureOf(
  kind: 'ready' | 'exception' | 'closed' = 'ready',
  overrides: Record<string, unknown> = {},
) {
  const name =
    kind === 'ready'
      ? 'closure-ready'
      : kind === 'exception'
        ? 'closure-exception'
        : 'closure-closed';
  return { ...structuredClone(captured(name)), intake_id: VENDOR_ID, ...overrides };
}

export function correctionOf(overrides: Record<string, unknown> = {}) {
  return { ...structuredClone(captured('correction')), ...overrides };
}

/** A row of the worklist, as far as a stand-in of the server has to read it. */
interface StandInRow {
  readonly work_state: string;
  readonly parcel: {
    readonly id: string;
    readonly ordinal: number;
    readonly state: string;
    readonly waiting_for_vendor: unknown;
  } | null;
  readonly order: unknown;
}

/**
 * The worklist as the server answers a request (`listIntakeOrders`, 5.122.0): the **view and the filters are applied before the page**, in the server's order (the places of the parcels; newest first when asked), and
 * the page is the first `page_size` rows of what is left. A test that stands in for the server uses this and never a list it paged by hand, so that a screen that read the list in pages would be caught.
 */
export function serverWorklist(
  rows: readonly StandInRow[],
  request: Request,
  progress: ProgressOverrides = {},
  overrides: Record<string, unknown> = {},
) {
  const query = new URL(request.url).searchParams;
  const view = query.get('view') ?? 'all';
  const parcel = query.get('parcel_id');
  const afterOrdinal = query.get('after_ordinal');
  const waiting = (row: StandInRow): boolean =>
    row.order === null && row.parcel?.waiting_for_vendor !== null && row.parcel !== null;
  let shown = rows.filter((row) => {
    if (view === 'needs_order' && row.work_state !== 'NEEDS_ORDER') return false;
    if (view === 'awaiting_arrival' && row.parcel?.state !== 'EXPECTED') return false;
    if (view === 'waiting_for_vendor' && !waiting(row)) return false;
    if (parcel !== null && row.parcel?.id.toLowerCase() !== parcel.toLowerCase()) return false;
    if (
      afterOrdinal !== null &&
      !(row.parcel !== null && row.parcel.ordinal > Number(afterOrdinal))
    ) {
      return false;
    }
    if (query.get('not_waiting') === 'true' && waiting(row)) return false;
    if (query.get('without_order') === 'true' && row.order !== null) return false;
    return true;
  });
  if (query.get('newest_first') === 'true') shown = [...shown].reverse();
  const size = Number(query.get('page_size') ?? 25);
  return worklistOf(shown.slice(0, size), progress, {
    next_page_token: shown.length > size ? 'more' : null,
    ...overrides,
  });
}
