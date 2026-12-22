import type { components } from '@melarc/api-client';

import type { StatusMap } from '../../../components/ui/status-badge/StatusBadge';
import type {
  CorrectionState,
  GateState,
  PriceComponentView,
  WorkState,
  WorklistViewId,
} from '../../../platform/hub-orders/orders-shape';
import { ORDERS_WORDS as WORDS } from '../../../platform/problem/orders-copy';

/**
 * How the order screens (S1.40) put a fact into words and into a place: the routes, the tone of each state and the words a price's parts are told in. **The words themselves are in `ORDERS_WORDS`
 * (`platform/problem/orders-copy.ts`), drafts for the Product Owner; this holds the tone of each state, which the words never carry alone.** Nothing here works out a price, a count or a date: they are the
 * server's, and this only puts them into words. Every mapping is typed over the contract's enumeration, so a value the contract adds is a compile error here until someone decides how it reads.
 */

/** A vendor's orders: the work that is really left, and the pages of its acts. */
export const ordersPath = (intakeId: string): string => `/intakes/${intakeId}/orders`;
/**
 * The form of an order: for one parcel, or (with none) for the next one that needs an order. **`after` is the place of the parcel just saved or marked**: the next order moves forward from it, and passes over a
 * parcel that is waited on (D-S7-12), and only when none is left after it does it go back to the lowest.
 */
export const newOrderPath = (intakeId: string, parcelId?: string, after?: number): string =>
  parcelId === undefined
    ? after === undefined
      ? `/intakes/${intakeId}/orders/new`
      : `/intakes/${intakeId}/orders/new?after=${String(after)}`
    : `/intakes/${intakeId}/orders/new?parcel=${parcelId}`;
export const closePath = (intakeId: string): string => `/intakes/${intakeId}/close`;
export const summaryPath = (intakeId: string): string => `/intakes/${intakeId}/summary`;
/** An order, and the page of its change. */
export const orderPath = (orderId: string): string => `/orders/${orderId}`;
export const amendPath = (orderId: string): string => `/orders/${orderId}/amend`;
export const CORRECTIONS_PATH = '/payer-corrections';
export const correctionPath = (id: string): string => `/payer-corrections/${id}`;
/** The changes of address of confirmed orders (S1.39g), and one of them. */
export const TERMS_PATH = '/order-terms-changes';
export const termsChangePath = (id: string): string => `/order-terms-changes/${id}`;
export const CLOSED_VENDORS_PATH = '/closed-vendors';
export const ORDERS_TO_MAKE_PATH = '/orders-to-make';
export const RECEIVING_PATH = '/receiving';
/** The first crumb of every order page: where an officer finds the work, and the page they came from (Orders to make), never Receiving, which is the check-in's. */
export const TO_MAKE_CRUMB = { label: WORDS.toMake.title, to: ORDERS_TO_MAKE_PATH } as const;
export const messageLogPath = (requestId: string): string =>
  `/messages?subject=${requestId}&subject_type=PICKUP_REQUEST`;

/** The tone of each state of a parcel's work, which the label never carries alone. */
export const WORK_STATE_MAP: StatusMap<WorkState> = {
  NEEDS_ORDER: { tone: 'warning', label: WORDS.workspace.state.NEEDS_ORDER },
  AWAITING_ARRIVAL: { tone: 'neutral', label: WORDS.workspace.state.AWAITING_ARRIVAL },
  PREPARED: { tone: 'info', label: WORDS.workspace.state.PREPARED },
  ITEMIZED: { tone: 'success', label: WORDS.workspace.state.ITEMIZED },
  MISSING: { tone: 'danger', label: WORDS.workspace.state.MISSING },
};

/** What an order's price is, beside what its commercial state is: an early quote is not a fixed price. */
export type OrderStanding =
  'EARLY_QUOTE' | 'FROZEN' | 'REVERSED' | 'PARCEL_MISSING' | 'PARCEL_NOT_RECEIVED';
export const ORDER_STANDING_MAP: StatusMap<OrderStanding> = {
  EARLY_QUOTE: { tone: 'info', label: WORDS.record.status.EARLY_QUOTE },
  FROZEN: { tone: 'success', label: WORDS.record.status.FROZEN },
  REVERSED: { tone: 'neutral', label: WORDS.record.status.REVERSED },
  // The order made early for a parcel that is missing is not waiting for it, and one whose parcel was written off is a record (D-D6, D-S7-4).
  PARCEL_MISSING: { tone: 'danger', label: WORDS.record.status.PARCEL_MISSING },
  PARCEL_NOT_RECEIVED: { tone: 'neutral', label: WORDS.record.status.PARCEL_NOT_RECEIVED },
};

/** A parcel's call before dispatch (SLICE-002, B10): the words of the search of records, until the call screens (E2) are built. Drafts for the Product Owner. */
export const CALL_STATE_MAP: StatusMap<components['schemas']['RecipientConfirmation']['state']> = {
  AWAITING_ATTEMPT: { tone: 'neutral', label: 'Waiting for the call' },
  ATTEMPTED_NO_ANSWER: { tone: 'warning', label: 'Not reached' },
  CONFIRMED: { tone: 'success', label: 'Confirmed' },
  DETAILS_CORRECTION_REQUIRED: { tone: 'warning', label: 'Details to correct' },
  REFUSED: { tone: 'danger', label: 'Refused' },
  ESCALATED: { tone: 'warning', label: 'Waiting for a decision' },
  MAX_ATTEMPTS_REACHED: { tone: 'warning', label: 'No more attempts' },
};

export const CORRECTION_STATE_MAP: StatusMap<CorrectionState> = {
  REQUESTED: { tone: 'warning', label: WORDS.corrections.state.REQUESTED },
  APPROVED: { tone: 'success', label: WORDS.corrections.state.APPROVED },
  REJECTED: { tone: 'neutral', label: WORDS.corrections.state.REJECTED },
};

/** Where an order stands commercially, in the words of the floor: it never says an order is paid when it is only not charged. */
export function commercialText(state: string | null): string | undefined {
  if (state === null) return undefined;
  return (WORDS.record.commercial as Readonly<Record<string, string>>)[state];
}

export const GATE_WORDS: Readonly<Record<GateState, string>> = WORDS.review.gate;

/** The name of a service area, in the words of the floor: its code (`ACCRA_TEMA`) is the server's and is never drawn; a code the table has no words for is told in sentence case. */
export function areaText(code: string): string {
  const known = (WORDS.areas as Readonly<Record<string, string>>)[code];
  if (known !== undefined) return known;
  const spaced = code.toLowerCase().replaceAll('_', ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** The name of a part of a price, in the words of the floor; a kind the table has no words for is told as another charge and never as its code. */
export function componentText(component: PriceComponentView): string {
  return (
    (WORDS.review.kinds as Readonly<Record<string, string>>)[component.kind] ??
    WORDS.review.unknownKind
  );
}

/** Whether a worklist view is one of the server's. */
export const isWorklistView = (value: string | null): value is WorklistViewId =>
  value === 'all' ||
  value === 'needs_order' ||
  value === 'awaiting_arrival' ||
  value === 'prepared' ||
  value === 'itemized' ||
  value === 'payment_required' ||
  value === 'missing' ||
  value === 'waiting_for_vendor';

/** The way a window of the day is told: `09:00 to 13:00`, or nothing where the server gave none. */
export function windowText(start: string | null, end: string | null): string | undefined {
  return start === null || end === null ? undefined : `${start} to ${end}`;
}
