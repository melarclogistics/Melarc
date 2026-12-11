import { describe, expect, it } from 'vitest';

import { componentsOfSnapshot, offDayPremiumOf, type PremiumTerms } from './off-day-premium.js';

const FEE = { kind: 'SERVICE_AREA_BASE_FEE', amount_minor: 3500 };
const OFF = { kind: 'CORRIDOR_OFF_DAY_FEE', amount_minor: 8000 };
const terms = (
  components: PremiumTerms['components'],
  requestedDate: string | null = null,
): PremiumTerms => ({ components, requestedDate });

describe('the premium of a delivery off its corridor’s batch day (D-CL8, AC-SLICE-001-109)', () => {
  // Break caught: a delivery on the batch day, or in the area, asked to be confirmed; or the premium left out of the terms.
  it('has no premium, and asks nothing, where the delivery is not off its batch day', () => {
    expect(offDayPremiumOf(terms([FEE]), null)).toEqual({
      amountMinor: null,
      confirmationRequired: false,
    });
    expect(offDayPremiumOf(terms([FEE]), terms([OFF], '2026-11-03'))).toEqual({
      amountMinor: null,
      confirmationRequired: false,
    });
  });

  // Break caught: a new order that carries the premium and is not asked to be confirmed.
  it('asks a new order that carries the premium to be confirmed, with the amount', () => {
    expect(offDayPremiumOf(terms([OFF], '2026-11-03'), null)).toEqual({
      amountMinor: 8000,
      confirmationRequired: true,
    });
  });

  // Break caught: an amendment that leaves the premium and the date as they were asked again, or one that makes either new let through.
  it('asks an amendment to confirm only what it makes new: a premium the order did not carry, another amount, or another date', () => {
    const held = terms([OFF], '2026-11-03');
    // Nothing of the premium moved: the size, the payer or the recipient was corrected, and the agreement stands.
    expect(offDayPremiumOf(terms([OFF], '2026-11-03'), held)).toEqual({
      amountMinor: 8000,
      confirmationRequired: false,
    });
    // The premium is new: the order held a base fee, and the destination or the date now makes it off its batch day.
    expect(offDayPremiumOf(terms([OFF], '2026-11-03'), terms([FEE]))).toMatchObject({
      confirmationRequired: true,
    });
    // Another amount: the destination is another corridor, or the hub's off-day fee moved.
    expect(
      offDayPremiumOf(
        terms([{ kind: 'CORRIDOR_OFF_DAY_FEE', amount_minor: 7000 }], '2026-11-03'),
        held,
      ),
    ).toEqual({ amountMinor: 7000, confirmationRequired: true });
    // The same premium for another day: the agreement was for the first.
    expect(offDayPremiumOf(terms([OFF], '2026-11-04'), held)).toMatchObject({
      confirmationRequired: true,
    });
  });

  // Break caught: a stored snapshot that is not read, taking an order as carrying a premium it was never confirmed for.
  it('reads the components of a stored snapshot, and none from one that is not in the shape pricing writes', () => {
    expect(
      componentsOfSnapshot({
        total_minor: 8000,
        components: [{ ...OFF, hub_id: 'h', setting_key: 'corridor_off_day_fee' }],
      }),
    ).toEqual([OFF]);
    expect(componentsOfSnapshot({})).toEqual([]);
    expect(componentsOfSnapshot({ components: 'none' })).toEqual([]);
    expect(
      componentsOfSnapshot({
        components: [null, 3, { kind: 'X' }, { kind: 'Y', amount_minor: 'many' }, FEE],
      }),
    ).toEqual([FEE]);
  });
});
