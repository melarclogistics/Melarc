/**
 * The premium of a delivery outside a corridor's batch day, and when a save must carry the officer's confirmation of it (D-CL8, 5 December 2026; OB-S1-149; AC-SLICE-001-109).
 *
 * The premium is the price component `CORRIDOR_OFF_DAY_FEE` (`pricing/price-calculation.ts`): a corridor delivery asked for on a day other than its batch day is accepted and priced at the corridor's off-day
 * fee, and **the agreement to that premium is made outside the system** (the vendor asked and the recipient agreed, or the officer called the recipient). The order form shows the premium with its amount and
 * the officer confirms that it has been agreed before saving; the API refuses the save without the confirmation, and keeps it with the officer and the time (the audit event
 * `pricing.off_day_premium.confirmed`). **Pure**: it reads the components of two sets of terms and nothing else.
 *
 * A new order carries a premium that is new, so it is always confirmed. **An amendment confirms again only what it makes new**: a premium the order did not carry, another amount (the destination, or the
 * hub's off-day fee, moved), or the same premium for another date. An amendment that leaves the premium and the date as they were (a correction of the size, of the payer) asks nothing more, because
 * the agreement was made for that date at that amount.
 */

/** The component of the corridor's off-day fee, as `priceOf` names it. */
export const OFF_DAY_FEE_KIND = 'CORRIDOR_OFF_DAY_FEE';

/** What the premium check reads of one set of terms: the kinds and amounts of its price components and the date that was asked for. */
export interface PremiumTerms {
  readonly components: readonly { readonly kind: string; readonly amount_minor: number }[];
  readonly requestedDate: string | null;
}

export interface OffDayPremium {
  /** The premium the terms carry, in pesewas, or null when the delivery is not off its corridor's batch day. */
  readonly amountMinor: number | null;
  /** Whether a save of these terms must carry the officer's confirmation that the premium was agreed. */
  readonly confirmationRequired: boolean;
}

/**
 * The premium of the terms being saved, and whether this save must be confirmed. `held` is the order as it stands when the save is an amendment, and null for an order that is not made yet.
 */
export function offDayPremiumOf(now: PremiumTerms, held: PremiumTerms | null): OffDayPremium {
  const premium = now.components.find((component) => component.kind === OFF_DAY_FEE_KIND);
  if (premium === undefined) return { amountMinor: null, confirmationRequired: false };
  const before = held?.components.find((component) => component.kind === OFF_DAY_FEE_KIND);
  const unchanged =
    held !== null &&
    before !== undefined &&
    before.amount_minor === premium.amount_minor &&
    held.requestedDate === now.requestedDate;
  return { amountMinor: premium.amount_minor, confirmationRequired: !unchanged };
}

/**
 * The components of an order's stored price snapshot (`price_components_snapshot`), as far as the premium check reads them. A snapshot that is not the shape the pricing writes (it cannot be: the guard of
 * the order holds it) reads as having no component, so that the order is taken as not carrying a premium and the save asks to be confirmed, never the other way round.
 */
export function componentsOfSnapshot(
  snapshot: Readonly<Record<string, unknown>>,
): PremiumTerms['components'] {
  const list = snapshot['components'];
  if (!Array.isArray(list)) return [];
  const found: { kind: string; amount_minor: number }[] = [];
  for (const entry of list as readonly unknown[]) {
    if (entry === null || typeof entry !== 'object') continue;
    const { kind, amount_minor: amount } = entry as { kind?: unknown; amount_minor?: unknown };
    if (typeof kind === 'string' && typeof amount === 'number') {
      found.push({ kind, amount_minor: amount });
    }
  }
  return found;
}
