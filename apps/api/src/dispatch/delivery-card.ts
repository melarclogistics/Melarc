import { LOCATION_MEMBERS } from './recipient-confirmation-schemas.js';

/** A row of `melarc.delivery_cards` (migration 0194), with its two numbers and its day as text. */
export interface DeliveryCardRow {
  readonly order_id: string;
  readonly order_code: string;
  readonly sender_name: string | null;
  readonly recipient_name: string | null;
  readonly recipient_phone: string | null;
  readonly destination: Readonly<Record<string, unknown>> | null;
  readonly refined_location_note: string | null;
  readonly zone_name: string | null;
  readonly committed_date: string | null;
  readonly payer_intent: string | null;
  readonly recipient_minor: string | number | null;
  readonly size_class: string;
  readonly is_high_value: boolean;
  readonly is_serialized_goods: boolean;
  readonly parcel_photo_evidence_id: string | null;
}

export type CardLocation = Partial<Record<(typeof LOCATION_MEMBERS)[number], string | number>> & {
  readonly address: string;
};

/** openapi.yaml `DeliveryCard`. */
export interface DeliveryCardView {
  readonly order_id: string;
  readonly order_code: string;
  readonly sender_name: string | null;
  readonly recipient_name: string;
  readonly recipient_phone: string;
  readonly destination: CardLocation;
  readonly refined_location_note: string | null;
  readonly zone_name: string;
  readonly committed_date: string;
  readonly payer: 'SENDER' | 'RECIPIENT' | 'SPLIT';
  readonly amount_due_minor: number;
  readonly payment_state: 'NOTHING_DUE' | 'DUE_AT_DOOR';
  readonly size_class: string;
  readonly handling_flags: readonly ('HIGH_VALUE' | 'SERIALIZED_GOODS')[];
  readonly parcel_photo_evidence_id: string | null;
}

/** Who pays the delivery fee, from the intent the order's portions were resolved by (`payer_allocation.payer_intent`). */
const PAYER_OF_INTENT: Readonly<Record<string, DeliveryCardView['payer']>> = {
  SENDER_PAYS_FULL: 'SENDER',
  RECIPIENT_PAYS: 'RECIPIENT',
  SPLIT: 'SPLIT',
};

/** A fact the order must hold and does not: a server error that is seen, never a card made up. */
function missing(order: string, what: string): Error {
  return new Error(`The order ${order} has no ${what} for its delivery card`);
}

/** The place as the contract names it (openapi.yaml `Location`), and nothing else of what the order stores. */
export function locationOf(
  order: string,
  stored: Readonly<Record<string, unknown>> | null,
): CardLocation {
  const address = stored?.address;
  if (typeof address !== 'string' || address.trim() === '') throw missing(order, 'address');
  const place: Record<string, string | number> = { address };
  for (const member of LOCATION_MEMBERS) {
    const value = stored?.[member];
    if (member !== 'address' && (typeof value === 'string' || typeof value === 'number')) {
      place[member] = value;
    }
  }
  return place as CardLocation;
}

/**
 * The rider's view of one delivery (openapi.yaml `DeliveryCard`; the Product Owner's ruling of 6 December 2026), from what the database's
 * reader gave (`melarc.delivery_cards`): who pays, **what the rider collects at the door** (the recipient's portion as it stands; `NOTHING_DUE`
 * where it is nothing) and **never the fee or how it was made**, which the reader does not even return. A fact the order should hold and does not
 * is a server error, never a card made up.
 */
export function deliveryCardOf(row: DeliveryCardRow): DeliveryCardView {
  if (row.recipient_phone === null) throw missing(row.order_id, 'recipient');
  return {
    ...planningCardOf(row),
    recipient_phone: row.recipient_phone,
    parcel_photo_evidence_id: row.parcel_photo_evidence_id,
  };
}

/** The card without the recipient's number or the parcel's photo: what a rider plans with before its run is released (task C4). */
export type DeliveryPlanningCardView = Omit<
  DeliveryCardView,
  'recipient_phone' | 'parcel_photo_evidence_id'
>;

export function planningCardOf(row: DeliveryCardRow): DeliveryPlanningCardView {
  const order = row.order_id;
  const payer = row.payer_intent === null ? undefined : PAYER_OF_INTENT[row.payer_intent];
  if (payer === undefined) throw missing(order, 'payer');
  const due = Number(row.recipient_minor);
  if (row.recipient_minor === null || !Number.isSafeInteger(due) || due < 0) {
    throw missing(order, 'amount due');
  }
  if (row.recipient_name === null) throw missing(order, 'recipient');
  if (row.zone_name === null) throw missing(order, 'zone');
  if (row.committed_date === null) throw missing(order, 'delivery date');
  const flags: ('HIGH_VALUE' | 'SERIALIZED_GOODS')[] = [];
  if (row.is_high_value) flags.push('HIGH_VALUE');
  if (row.is_serialized_goods) flags.push('SERIALIZED_GOODS');
  return {
    order_id: order,
    order_code: row.order_code,
    sender_name: row.sender_name,
    recipient_name: row.recipient_name,
    destination: locationOf(order, row.destination),
    refined_location_note: row.refined_location_note,
    zone_name: row.zone_name,
    committed_date: row.committed_date,
    payer,
    amount_due_minor: due,
    payment_state: due > 0 ? 'DUE_AT_DOOR' : 'NOTHING_DUE',
    size_class: row.size_class,
    handling_flags: flags,
  };
}
