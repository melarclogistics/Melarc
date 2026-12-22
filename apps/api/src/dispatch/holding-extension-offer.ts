/**
 * The one extension of a held parcel, offered by the server (SLICE-002, Batch 13, A2 of the second audit). **The database judges the parcel's facts once**: `melarc.hold_extension_terms` (migration 0248) is the judgement the
 * writer (`decide_hold_extension`) asks before it records a grant and the one the read asks for a page of the holding area, so the offer and the grant cannot differ. What the database does not know is the caller's own
 * standing, which is added here and is the writer's own two checks: the key that works the holding area at the parcel's hub, and Senior Ops' tier.
 *
 * **A parcel that is missing, damaged or under a physical investigation, and an order the recipient denied, is offered no extension, whatever else it waits for** (the owner's decision 3 of 22 December 2026, migration 0262: `extension_physical_hold`,
 * `extension_order_denied`); every other kind of hold, a refusal and a disputed fee included, is offered it, and the extension lifts none of their restrictions.
 *
 * `can_grant` is true only where the grant would be accepted now. Nothing here is a date's presence: a date limit exists only once an extension was granted, so it says nothing about whether one can be.
 */

/** What stands between an officer and the one extension: the caller's own standing first, then the parcel's facts in the writer's own order, as the rule each refusal names. */
export const EXTENSION_BLOCKERS = [
  'authority',
  'senior',
  'hold_settings',
  'not_held',
  'extension_physical_hold',
  'extension_order_denied',
  'extension_needs_vendor',
  'extension_used',
  'extension_deadline_passed',
] as const;
export type ExtensionBlocker = (typeof EXTENSION_BLOCKERS)[number];

export interface ExtensionOffer {
  /** Whether this caller may grant the parcel's one extension now. */
  readonly can_grant: boolean;
  /** The first thing that stands in the way, as the rule its refusal names; null where nothing does. */
  readonly blocked_by: ExtensionBlocker | null;
  /** The day the hold would go before Senior Ops if it were granted now. Present where the parcel's facts allow a grant. */
  readonly review_on_if_granted: string | null;
  /** The last day a new delivery day may be agreed now, without the extension: the first promise and the hub's window. */
  readonly delivery_window_ends_on: string | null;
  /** The last day it could be agreed with the extension, where that part is still open; null where it is over or cannot be told. */
  readonly delivery_date_limit_if_granted: string | null;
}

/** What `melarc.hold_extension_offers` gives for an order, as the service reads it. */
export interface ExtensionFacts {
  readonly blocked_by: string | null;
  readonly review_on_if_granted: string | null;
  readonly window_limit: string | null;
  readonly limit_if_granted: string | null;
}

/** The caller's standing for the writer's two checks, at the parcel's hub. */
export interface CallerStanding {
  /** The key that works the holding area is held for the parcel's hub. */
  readonly works: boolean;
  /** The grant of that key is Senior Ops' or above. */
  readonly senior: boolean;
}

const isFactBlocker = (value: string): value is ExtensionBlocker =>
  (EXTENSION_BLOCKERS as readonly string[]).includes(value);

/**
 * The offer of one parcel. Where the database gave no answer (an order the page names that it could not judge) nothing is offered and the parcel is told as not held: an unknown fact is never an offer.
 * The parcel's own blocker is told before the caller's, because it is true for everyone: "no Vendor to agree" is not mended by asking Senior Ops.
 */
export function extensionOffer(
  facts: ExtensionFacts | undefined,
  standing: CallerStanding,
): ExtensionOffer {
  if (facts === undefined) {
    return {
      can_grant: false,
      blocked_by: 'not_held',
      review_on_if_granted: null,
      delivery_window_ends_on: null,
      delivery_date_limit_if_granted: null,
    };
  }
  let blocked: ExtensionBlocker | null = null;
  if (facts.blocked_by !== null) {
    // A rule the database names that this build does not know is never an offer: it is told as not held, the safe words.
    blocked = isFactBlocker(facts.blocked_by) ? facts.blocked_by : 'not_held';
  } else if (!standing.works) {
    blocked = 'authority';
  } else if (!standing.senior) {
    blocked = 'senior';
  }
  const open = facts.blocked_by === null;
  return {
    can_grant: blocked === null,
    blocked_by: blocked,
    review_on_if_granted: open ? facts.review_on_if_granted : null,
    delivery_window_ends_on: open ? facts.window_limit : null,
    delivery_date_limit_if_granted: open ? facts.limit_if_granted : null,
  };
}
