import { describe, expect, it } from 'vitest';

import { buildAttempt, EMPTY_CALL_FORM, pesewasOf, type CallForm } from './call-form-model';

const VERSION = '4d5e6f70-8192-4d0e-9f2a-3b4c5d6e7f80';
const REASONS = [
  { code: 'NO_ANSWER', label: 'No answer', requiresNote: false },
  { code: 'THIRD_PARTY_ANSWERED', label: 'Someone else answered', requiresNote: true },
];
const form = (more: Partial<CallForm>): CallForm => ({ ...EMPTY_CALL_FORM, ...more });

describe('the body of a call', () => {
  it('asks the officer to choose an outcome, and puts none first', () => {
    expect(buildAttempt(EMPTY_CALL_FORM, VERSION, REASONS)).toEqual({
      errors: { outcome: 'Choose how the call went.' },
    });
  });

  it('names the version it was about and a reason from the catalogue exactly where the call did not get through', () => {
    expect(buildAttempt(form({ outcome: 'unreachable' }), VERSION, REASONS)).toEqual({
      errors: { reason: 'Choose why the call did not get through.' },
    });
    expect(
      buildAttempt(form({ outcome: 'unreachable', reason: 'NO_ANSWER' }), VERSION, REASONS),
    ).toEqual({
      body: { contact_version: VERSION, outcome: 'unreachable', reason_code: 'NO_ANSWER' },
    });
    expect(
      buildAttempt(
        form({ outcome: 'unreachable', reason: 'THIRD_PARTY_ANSWERED' }),
        VERSION,
        REASONS,
      ),
    ).toEqual({ errors: { note: 'This reason needs a note. Write what was said.' } });
    expect(
      buildAttempt(form({ outcome: 'unreachable', reason: 'MADE_UP' }), VERSION, REASONS),
    ).toHaveProperty('errors.reason');
  });

  // Break caught: a reason sent with a call that reached the person, or a time sent with a day.
  it('sends a reason only with a call that did not get through, a day and no time with a reschedule', () => {
    const confirmed = buildAttempt(
      form({ outcome: 'confirmed', reason: 'NO_ANSWER' }),
      VERSION,
      REASONS,
    );
    expect(confirmed).toEqual({ body: { contact_version: VERSION, outcome: 'confirmed' } });
    expect(buildAttempt(form({ outcome: 'reschedule' }), VERSION, REASONS)).toHaveProperty(
      'errors.requestedDate',
    );
    const moved = buildAttempt(
      form({ outcome: 'reschedule', requestedDate: '2026-12-21' }),
      VERSION,
      REASONS,
    );
    expect(moved).toEqual({
      body: { contact_version: VERSION, outcome: 'reschedule', requested_date: '2026-12-21' },
    });
    expect(JSON.stringify(moved)).not.toMatch(/window|time_slot|strict/);
  });

  it('needs the address for an address correction, and may give a place with a new day', () => {
    expect(buildAttempt(form({ outcome: 'address_correction' }), VERSION, REASONS)).toHaveProperty(
      'errors.address',
    );
    expect(
      buildAttempt(
        form({
          outcome: 'address_correction',
          addressText: '9 Palm Close',
          landmark: 'By the school',
        }),
        VERSION,
        REASONS,
      ),
    ).toEqual({
      body: {
        contact_version: VERSION,
        outcome: 'address_correction',
        corrected_address: { address: '9 Palm Close', landmark: 'By the school' },
      },
    });
    const day = buildAttempt(
      form({ outcome: 'reschedule', requestedDate: '2026-12-21', addressText: '9 Palm Close' }),
      VERSION,
      REASONS,
    );
    expect(day).toEqual({
      body: {
        contact_version: VERSION,
        outcome: 'reschedule',
        requested_date: '2026-12-21',
        corrected_address: { address: '9 Palm Close' },
      },
    });
  });

  it('records what one conversation agreed: the place, a receiver, the amount told and whether the route can reach it', () => {
    const built = buildAttempt(
      form({
        outcome: 'confirmed',
        refinedPlace: 'Office reception',
        receiverName: 'Esi Owusu',
        receiverPhone: '0244000111',
        amountTold: '35.5',
        routeWorkable: true,
        note: ' Agreed ',
      }),
      VERSION,
      REASONS,
    );
    expect(built).toEqual({
      body: {
        contact_version: VERSION,
        outcome: 'confirmed',
        note: 'Agreed',
        refined_location_note: 'Office reception',
        agreement: {
          agreed_by: 'RECIPIENT',
          receiver: { name: 'Esi Owusu', phone: '0244000111' },
          route_workable: true,
          amount_due_minor: 3550,
        },
      },
    });
  });

  it('refuses a receiver with half its facts, and an amount that is not a figure', () => {
    expect(
      buildAttempt(form({ outcome: 'confirmed', receiverName: 'Esi' }), VERSION, REASONS),
    ).toHaveProperty('errors.receiverPhone');
    expect(
      buildAttempt(form({ outcome: 'confirmed', receiverPhone: '0244000111' }), VERSION, REASONS),
    ).toHaveProperty('errors.receiverName');
    expect(
      buildAttempt(form({ outcome: 'confirmed', amountTold: 'thirty' }), VERSION, REASONS),
    ).toHaveProperty('errors.amountTold');
  });
});

describe('an amount in cedis', () => {
  // Break caught: a float made of an amount of money, so that 35.1 becomes 3509.9999999999995 pesewas.
  it('becomes whole pesewas with no float, and anything that is not a figure is nothing', () => {
    expect(pesewasOf('35')).toBe(3500);
    expect(pesewasOf('35.1')).toBe(3510);
    expect(pesewasOf('35.10')).toBe(3510);
    expect(pesewasOf('0.05')).toBe(5);
    expect(pesewasOf('35.123')).toBeUndefined();
    expect(pesewasOf('-3')).toBeUndefined();
    expect(pesewasOf('1e3')).toBeUndefined();
    expect(pesewasOf('')).toBeUndefined();
  });
});
