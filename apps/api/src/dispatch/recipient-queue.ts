/**
 * THE CONFIRMATION QUEUE OF A HUB (SLICE-002, task B10; Round 6 section 6.2; D-02-55; `AC-SLICE-002-74`). The database answers the facts of each parcel before departure once
 * (`melarc.recipient_queue_facts`); the five views are derived from them **here, in one place**, so that a view's count and its list cannot disagree. A staff list shows a telephone number masked
 * wherever it stands (the card, a landmark, an address); the full card is the record's and the rider's. Pure: no database.
 */
import { maskPhoneNumbers } from '../platform/audit/phone-in-text.js';
import { maskedPhone } from '../platform/lookup/lookup-query.js';
import type { DeliveryCardView } from './delivery-card.js';

/** The views of the queue. An order may be in several: it can need Ops and be held. */
export const QUEUE_VIEWS = ['NEEDS_OPS', 'ON_HOLD', 'RIDER_CALLS', 'CONFIRMED', 'ALL'] as const;
export type QueueView = (typeof QUEUE_VIEWS)[number];

/** The count of distinct orders in each view. **Never added up**: the views overlap. */
export interface QueueCounts {
  readonly needs_ops: number;
  readonly on_hold: number;
  readonly rider_calls: number;
  readonly confirmed: number;
  readonly all: number;
}

/** What `melarc.recipient_queue_facts` answers of one parcel that the views are derived from. */
export interface QueueFacts {
  readonly confirmation_state: string;
  readonly committed_date: string | null;
  readonly held_category: string | null;
  readonly contact_owner: string | null;
  readonly carry_due: boolean;
  readonly review_flagged: boolean;
  readonly instruction_pending: boolean;
  readonly morning_state: string | null;
  readonly morning_reason: string | null;
  readonly run_state: string | null;
  readonly run_released: boolean | null;
  readonly rider_confirmed: boolean;
}

export interface QueueSignals {
  /** A sender's notice of the parcel reached nobody who can act on it: Ops tells the sender (the exception's own rule). */
  readonly senderFollowUp: boolean;
  /** A rider holds the call now. */
  readonly riderCalling: boolean;
}

/** A recipient's morning text Ops can act on: lost, failed, missed, or unsendable for want of a number or an amount. */
export function morningTextNeedsOps(state: string | null, reason: string | null): boolean {
  switch (state) {
    case 'FAILED':
    case 'UNCERTAIN':
    case 'MISSED':
      return true;
    case 'SUPPRESSED':
      return reason === 'AMOUNT_UNRESOLVED' || reason === 'NO_DESTINATION';
    case 'BLOCKED':
      return reason === 'AMOUNT_UNRESOLVED' || reason === 'NO_NUMBER';
    default:
      return false;
  }
}

/** The states a call is still due for (a confirmed record takes its delivery-day call until the rider confirms it). */
const DUE_STATES: readonly string[] = ['AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED'];

/**
 * **Needs Ops** is what an officer can act on now: a held state Ops owns, a parcel a carry path meets and nobody has yet flagged for the dispatch decision, an instruction not yet applied, a sender Ops must tell,
 * a morning text to act on. **On hold** is every blocked parcel, those awaiting someone else included. **Rider calls** is the calls due today on a released run, and those a rider holds. **Confirmed** is the
 * record's confirmation alone (a dispute may still stand). `today` is the hub's day.
 */
export function queueViewsOf(
  facts: QueueFacts,
  signals: QueueSignals,
  today: string,
): readonly QueueView[] {
  const held = facts.held_category !== null;
  const needsOps =
    (held && facts.contact_owner === 'OPS') ||
    (facts.carry_due && !facts.review_flagged) ||
    facts.instruction_pending ||
    signals.senderFollowUp ||
    morningTextNeedsOps(facts.morning_state, facts.morning_reason);
  const due =
    facts.run_state === 'DRAFT' &&
    facts.run_released === true &&
    facts.committed_date === today &&
    !facts.rider_confirmed &&
    facts.contact_owner !== 'OPS' &&
    DUE_STATES.includes(facts.confirmation_state);
  const views: QueueView[] = [];
  if (needsOps) views.push('NEEDS_OPS');
  if (held) views.push('ON_HOLD');
  if (signals.riderCalling || due) views.push('RIDER_CALLS');
  if (facts.confirmation_state === 'CONFIRMED') views.push('CONFIRMED');
  views.push('ALL');
  return views;
}

/** The counts of the views over the parcels' views (each parcel once in each of its own). */
export function countsOf(parcels: readonly (readonly QueueView[])[]): QueueCounts {
  const of = (view: QueueView): number => parcels.filter((views) => views.includes(view)).length;
  return {
    needs_ops: of('NEEDS_OPS'),
    on_hold: of('ON_HOLD'),
    rider_calls: of('RIDER_CALLS'),
    confirmed: of('CONFIRMED'),
    all: of('ALL'),
  };
}

/** Words with any telephone number in them masked to its last three digits (the platform's reading of a number in words). */
export const maskNumbers = maskPhoneNumbers;

/** The card as a staff list shows it: the number as a hint (`+233******567`), and no number in any of its words. */
export type MaskedDeliveryCardView = Omit<DeliveryCardView, 'recipient_phone'> & {
  readonly recipient_phone_hint: string;
};

const wordsOf = (value: string | null): string | null =>
  value === null ? null : maskNumbers(value);
const placeOf = (destination: DeliveryCardView['destination']): DeliveryCardView['destination'] =>
  Object.fromEntries(
    Object.entries(destination).map(([member, value]) => [
      member,
      typeof value === 'string' ? maskNumbers(value) : value,
    ]),
  ) as DeliveryCardView['destination'];

export function maskedCardOf(card: DeliveryCardView): MaskedDeliveryCardView {
  const { recipient_phone: phone, destination, ...rest } = card;
  return {
    ...rest,
    recipient_name: maskNumbers(rest.recipient_name),
    sender_name: wordsOf(rest.sender_name),
    refined_location_note: wordsOf(rest.refined_location_note),
    destination: placeOf(destination),
    recipient_phone_hint: maskedPhone(phone),
  };
}

/**
 * The card with the telephone numbers in its words masked and the recipient's own number kept (Batch 11, the review of Batch 10, finding 08): for a staff read that still gives the card's number (the ready pool,
 * which only staff read). The words are the name of the recipient and of the sender, the refined note and every text of the place; the number the card carries is the contracted `recipient_phone`, which this never touches
 * (taking it off a staff pool is a proposal of delivery/planning/SLICE-002-STAFF-PAYLOAD-REVIEW.md). A projection of the answer: the visits, the suggestions and the pool are worked out from the whole words.
 */
export function wordsMaskedCardOf(card: DeliveryCardView): DeliveryCardView {
  return {
    ...card,
    recipient_name: maskNumbers(card.recipient_name),
    sender_name: wordsOf(card.sender_name),
    refined_location_note: wordsOf(card.refined_location_note),
    destination: placeOf(card.destination),
  };
}
