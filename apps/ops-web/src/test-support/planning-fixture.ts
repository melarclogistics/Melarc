import type { components } from '@melarc/api-client';

import { todayText } from '../platform/time/format-time';
import { PICKUP_HUB_ID } from './pickup-fixture';

/**
 * Real-shaped answers of the planning reads and acts (SLICE-002, E3: the ready pool, the day's runs, a saved run), for tests. Every field the contract requires is present and each value is synthetic;
 * the types are the contract's: nothing here describes the wire a second time. **A pool item carries the whole delivery card, the recipient's number included, as the contract's did, or the masked
 * card a staff read may carry from contract 5.193.0** (`masked: true`: the number as a hint and none in full), the two forms the contract allows, so that the tests prove the portal reads both and
 * draws neither the number nor the hint.
 */
type PoolOrderBody = components['schemas']['ReadyPoolOrder'];
type RunBody = components['schemas']['DeliveryRun'];

export { PICKUP_HUB_ID as PLANNING_HUB_ID };
export const OTHER_HUB_ID = '6c7d8e9f-0a12-4b3c-8d4e-5f6a7b8c9d0e';
/** A hub the session of a test does not list: a value in an address that names it is a hub the officer may not use. */
export const FOREIGN_HUB_ID = '7d8e9f0a-1b23-4c4d-9e5f-6a7b8c9d0e1f';
/** The two hubs of a session that reaches several: the switcher starts on *All hubs*, and a run is for one of them. */
export const PLANNING_HUBS = [
  { id: PICKUP_HUB_ID, display_name: 'Accra Central' },
  { id: OTHER_HUB_ID, display_name: 'Kumasi Hub' },
] as const;

/**
 * The day `days` after today in Accra, as the date field and the API write it (`YYYY-MM-DD`): a test that needs a day other than today's takes it from the clock it runs on, so that it never meets
 * the day the pool opens on by chance.
 */
export const dayInDays = (days: number): string =>
  new Date(Date.parse(`${todayText()}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The digits an officer types into the date field for a day (`DDMMYYYY`; the field puts the slashes in). */
export const digitsOfDay = (day: string): string => day.split('-').toReversed().join('');
export const ZONE_OSU = 'a1a1a1a1-0000-4000-8000-000000000001';
export const ZONE_LABONE = 'a1a1a1a1-0000-4000-8000-000000000002';
export const ZONE_TEMA = 'a1a1a1a1-0000-4000-8000-000000000003';

const hex = (letter: string): string => letter.charCodeAt(0).toString(16).padStart(2, '0');
/** A parcel's identifier, by a letter, so that a test can name one and the lists stay in order. */
export const orderId = (letter: string): string =>
  `b0b0b0${hex(letter)}-0000-4000-8000-0000000000${hex(letter)}`;
export const runId = (letter: string): string =>
  `c0c0c0${hex(letter)}-0000-4000-8000-0000000000${hex(letter)}`;
export const NUMBER_IN_THE_ANSWER = '+233241112233';
/** The same number as the masked card tells it (`recipient_phone_hint`): the country part and the last three digits, as the API makes a hint. */
export const HINT_IN_THE_ANSWER = '+233******233';

/** The revision the pool gives a parcel by default (`poolItem`), by its letter. */
export const revisionOf = (letter: string): string => `revision-of-${letter}`;

/** The `reviewed` list of a save of parcels chosen as the pool gave them, by letter, in the order of the list that is sent: each order once, with the revision it was chosen with. */
export const reviewedOf = (
  letters: readonly string[],
): { readonly order_id: string; readonly revision: string }[] =>
  letters.map((letter) => ({ order_id: orderId(letter), revision: revisionOf(letter) }));

export interface PoolItemOptions {
  readonly letter: string;
  readonly visit?: string;
  readonly visitSize?: number;
  readonly name?: string;
  readonly zone?: { id: string; name: string; locality?: string | null };
  readonly level?: number;
  readonly facts?: PoolOrderBody['priority']['facts'];
  readonly confirmation?: PoolOrderBody['confirmation_state'];
  readonly suggested?: number;
  readonly address?: string;
  /** The words a person typed into the parcel's place: a landmark, a note on the location, and the name of the sender (a test of what a screen does with a number typed into them). */
  readonly landmark?: string;
  readonly note?: string;
  readonly sender?: string;
  /** The revision the pool gives the parcel (opaque to the portal): by default one of its own letter, so that a test can say a parcel was changed by giving it another. */
  readonly revision?: string;
  /** The day the commitment in force names (`YYYY-MM-DD`), the size and the handling marks of the parcel: facts a run is planned on (Batch 11). */
  readonly committed?: string;
  readonly size?: PoolOrderBody['card']['size_class'];
  readonly handling?: PoolOrderBody['card']['handling_flags'];
  /**
   * The card in the masked form (`MaskedDeliveryCard`, contract 5.193.0): the recipient's number as a hint and **no number in full**; every other member of the parcel is the same, so that a test can say a
   * page or a judge reads the one form as it reads the other. Without it the card is the full one, with the number.
   */
  readonly masked?: boolean;
}

/** One parcel of the ready pool. `visit` names the parcel whose key the visit has (the lowest of its parcels), as the server's `visit_key`. */
export function poolItem(options: PoolItemOptions): PoolOrderBody {
  const id = orderId(options.letter);
  const zone = options.zone ?? { id: ZONE_OSU, name: 'Osu', locality: 'Osu' };
  // The one member in which the two forms of the card differ: the number in full, or its hint.
  const numberMember =
    options.masked === true
      ? { recipient_phone_hint: HINT_IN_THE_ANSWER }
      : { recipient_phone: NUMBER_IN_THE_ANSWER };
  return {
    order_id: id,
    responsible_hub_id: PICKUP_HUB_ID,
    commercial_state: 'PREPAID',
    confirmation_state: options.confirmation ?? 'AWAITING_ATTEMPT',
    card: {
      order_id: id,
      order_code: `ACC-OR-${options.letter.toUpperCase()}${options.letter.toUpperCase()}${options.letter.toUpperCase()}222`,
      sender_name: options.sender ?? 'Demo Fabrics Ltd',
      recipient_name: options.name ?? `Recipient ${options.letter.toUpperCase()}`,
      ...numberMember,
      destination: {
        address: options.address ?? `${options.letter.toUpperCase()} Demo Street, ${zone.name}`,
        ...(options.landmark === undefined ? {} : { landmark: options.landmark }),
      },
      refined_location_note: options.note ?? null,
      zone_name: zone.name,
      committed_date: options.committed ?? '2026-12-21',
      payer: 'RECIPIENT',
      amount_due_minor: 3500,
      payment_state: 'DUE_AT_DOOR',
      size_class: options.size ?? 'SMALL',
      handling_flags: options.handling ?? [],
      parcel_photo_evidence_id: null,
    },
    zone: { id: zone.id, name: zone.name, service_area: 'Accra', locality: zone.locality ?? null },
    // The opaque revision of the facts the card shows (Batch 12, F1): the portal never reads it, it only sends it back at the save (as the parcel was chosen).
    revision: options.revision ?? revisionOf(options.letter),
    visit_key: options.visit === undefined ? id : orderId(options.visit),
    visit_size: options.visitSize ?? 1,
    priority: { level: options.level ?? 7, facts: options.facts ?? [] },
    ...(options.suggested === undefined ? {} : { suggested_position: options.suggested }),
  };
}

/** A page of the pool; a test of a judge gives it items that are not the contract's on purpose, so it takes any. */
export const poolPage = (items: readonly unknown[], next: string | null = null) => ({
  items,
  next_page_token: next,
});

export interface RunOptions {
  readonly letter: string;
  readonly state?: RunBody['state'];
  readonly rider?: string | null;
  readonly released?: string | null;
  readonly parcels?: number | null;
  readonly date?: string;
}

/** One run as the list gives it: a summary with the parcel count staff are given. Nothing of its visits, approval or collection. */
export function runItem(options: RunOptions): Record<string, unknown> {
  return {
    id: runId(options.letter),
    code: `ACC-DR-${options.letter.toUpperCase()}${options.letter.toUpperCase()}${options.letter.toUpperCase()}333`,
    state: options.state ?? 'DRAFT',
    service_date: options.date ?? '2026-12-21',
    responsible_hub_id: PICKUP_HUB_ID,
    assigned_rider_id: options.rider ?? null,
    courier_provider_id: null,
    assigned_at: null,
    dispatched_at: null,
    started_at: null,
    released_for_confirmation_at: options.released ?? null,
    cancelled_at: null,
    cancellation_reason_code: null,
    ...(options.parcels === null ? {} : { parcel_count: options.parcels ?? 3 }),
  };
}

export const runsPage = (
  items: readonly Record<string, unknown>[],
  next: string | null = null,
) => ({
  items,
  next_page_token: next,
});

/** The run a creation made: a draft with a stop for each parcel listed, as the server makes it. */
export function createdRun(
  orderIds: readonly string[],
  letter = 'n',
  date = '2026-12-21',
): Record<string, unknown> {
  return {
    ...runItem({ letter, parcels: orderIds.length, date }),
    stops: orderIds.map((id, index) => ({
      id: `d${String(index)}d0d0d0-0000-4000-8000-000000000000`,
      order_id: id,
      sequence: index + 1,
      state: 'PENDING',
    })),
  };
}
