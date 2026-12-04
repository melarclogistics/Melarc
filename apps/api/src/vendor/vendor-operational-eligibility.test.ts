import { describe, expect, it } from 'vitest';

import { VENDOR_ORGANIZATION_STATUSES } from '../platform/auth/vendor/vendor-vocabulary.js';
import {
  CREDIT_RESERVATION_BUILT,
  eligibilityOf,
  type EligibilityFacts,
} from './vendor-operational-eligibility.js';

const AT = new Date('2026-11-30T09:00:00.000Z');
const ID = '3b2f6d52-0c3e-4a5e-9f5b-0d1d3d9a6a11';

const facts = (overrides: Partial<EligibilityFacts> = {}): EligibilityFacts => ({
  operationalStatus: 'ACTIVE',
  financialStatus: 'GOOD',
  allowanceState: 'DISABLED_PREPAYMENT_ONLY',
  securityHoldOpen: false,
  ...overrides,
});

describe('the derived eligibility of a vendor (AC-VENDOR-11, AC-VENDOR-12)', () => {
  it('lets an active vendor book and asks for prepayment when its allowance is disabled', () => {
    expect(eligibilityOf(ID, facts(), AT)).toEqual({
      vendorOrganizationId: ID,
      mayCreatePickup: true,
      mayConfirmVendorPaidOrder: true,
      requiresPrepayment: true,
      effectiveAt: '2026-11-30T09:00:00.000Z',
    });
  });

  it('lets only an ACTIVE organisation book, whatever the other two records say', () => {
    for (const status of VENDOR_ORGANIZATION_STATUSES) {
      expect(eligibilityOf(ID, facts({ operationalStatus: status }), AT).mayCreatePickup).toBe(
        status === 'ACTIVE',
      );
    }
  });

  it('does not take OVERDUE for suspension: an overdue vendor still books, and pays before dispatch', () => {
    const answer = eligibilityOf(ID, facts({ financialStatus: 'OVERDUE' }), AT);
    expect([answer.mayCreatePickup, answer.requiresPrepayment]).toEqual([true, true]);
  });

  it('reports what the commercial gate does and never what the flag says while no credit is reserved', () => {
    expect(CREDIT_RESERVATION_BUILT).toBe(false);
    for (const allowanceState of ['ENABLED', 'DISABLED_PREPAYMENT_ONLY'] as const) {
      for (const financialStatus of ['GOOD', 'OVERDUE'] as const) {
        expect(
          eligibilityOf(ID, facts({ allowanceState, financialStatus }), AT).requiresPrepayment,
        ).toBe(true);
      }
    }
  });

  it('would let credit be used only by an enabled allowance of a vendor in good standing, once a reservation exists', () => {
    const enabled = facts({ allowanceState: 'ENABLED' });
    expect(eligibilityOf(ID, enabled, AT, true).requiresPrepayment).toBe(false);
    expect(
      eligibilityOf(ID, { ...enabled, financialStatus: 'OVERDUE' }, AT, true).requiresPrepayment,
    ).toBe(true);
    expect(eligibilityOf(ID, facts(), AT, true).requiresPrepayment).toBe(true);
  });

  it('does not let a vendor with an open security hold book or confirm a vendor-paid order, and says nothing of why (AC-VSUSP-18)', () => {
    const held = eligibilityOf(ID, facts({ securityHoldOpen: true }), AT);
    expect([held.mayCreatePickup, held.mayConfirmVendorPaidOrder]).toEqual([false, false]);
    expect(Object.keys(held)).not.toContain('restrictionCategory');
    expect(JSON.stringify(held)).not.toMatch(/hold|risk|security/i);
  });

  it('carries no member that tells which condition holds', () => {
    expect(Object.keys(eligibilityOf(ID, facts({ allowanceState: 'ENABLED' }), AT)).sort()).toEqual(
      [
        'effectiveAt',
        'mayConfirmVendorPaidOrder',
        'mayCreatePickup',
        'requiresPrepayment',
        'vendorOrganizationId',
      ],
    );
  });
});
