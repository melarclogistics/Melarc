import { describe, expect, it } from 'vitest';

import { parseRecord } from '../../../../platform/dispatch/confirmation-shape';
import { fullCard, location, record } from '../../../../test-support/confirmation-fixture';
import {
  buildAttempt,
  CALL_FORM_WORDS,
  callBasisOf,
  detailsChangedSince,
  draftIsStale,
  EMPTY_CALL_FORM,
  isEmptyCallForm,
  pesewasOf,
  type CallForm,
} from './call-form-model';

const VERSION = '4d5e6f70-8192-4d0e-9f2a-3b4c5d6e7f80';
const REASONS = [
  { code: 'NO_ANSWER', label: 'No answer', requiresNote: false },
  { code: 'THIRD_PARTY_ANSWERED', label: 'Someone else answered', requiresNote: true },
];
const form = (more: Partial<CallForm>): CallForm => ({ ...EMPTY_CALL_FORM, ...more });

/** The body of a call that built, or a failure of the test when the form was refused. */
function bodyOf(built: ReturnType<typeof buildAttempt>) {
  if (!('body' in built)) throw new Error(`The form was refused: ${JSON.stringify(built.errors)}`);
  return built.body;
}

/** A form that holds something under every outcome: what an officer leaves behind when they change their mind about how the call went. */
const EVERYTHING: Partial<CallForm> = {
  reason: 'NO_ANSWER',
  note: 'Spoke to her',
  requestedDate: '2026-12-21',
  addressText: '9 Palm Close',
  landmark: 'By the school',
  refinedPlace: 'Office reception',
  receiverName: 'Esi Owusu',
  receiverPhone: '0244000111',
  amountTold: '35.50',
  routeWorkable: true,
};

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

  // Break caught (B9-01): a confirmed call that says the route reaches a changed place it does not have, or an agreement of one call sent with a different place it was not about.
  it('records what a confirmed call agreed: the place it may be left, a receiver and the amount told, and never that the route reaches a new place', () => {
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

describe('the agreement that comes with a place', () => {
  const place = {
    outcome: 'address_correction',
    addressText: '9 Palm Close',
    landmark: 'By the school',
  } as const;

  // Break caught (B9-01): a workable change of place with GHS 35 told, sent as the corrected address with the agreement left out, so that the server holds a change the recipient settled on the call.
  it('sends the address with who agreed, that the route reaches it and the amount told, in the one call', () => {
    const built = buildAttempt(
      form({ ...place, routeWorkable: true, amountTold: '35.00' }),
      VERSION,
      REASONS,
    );
    expect(built).toEqual({
      body: {
        contact_version: VERSION,
        outcome: 'address_correction',
        corrected_address: { address: '9 Palm Close', landmark: 'By the school' },
        agreement: { agreed_by: 'RECIPIENT', route_workable: true, amount_due_minor: 3500 },
      },
    });
    // The recipient asked for no other day and none is offered: no day and no time of any kind goes with a place.
    expect(JSON.stringify(built)).not.toMatch(/requested_date|window|time|slot/);
  });

  // Break caught (B9-01): consent inferred from an address, an agreement sent for an officer who ticked and typed nothing of one.
  it('sends no agreement at all when only an address was given', () => {
    const body = bodyOf(buildAttempt(form({ ...place }), VERSION, REASONS));
    expect(Object.keys(body).toSorted()).toEqual([
      'contact_version',
      'corrected_address',
      'outcome',
    ]);
  });

  // Break caught (B9-01): a receiver the recipient named on the call lost, or taken for the recipient's own number.
  it('names a receiver given on the call as the receiver of the agreement and never as the recipient’s number', () => {
    const body = bodyOf(
      buildAttempt(
        form({ ...place, receiverName: ' Esi Owusu ', receiverPhone: ' 024 400 0111 ' }),
        VERSION,
        REASONS,
      ),
    );
    expect(body.agreement).toEqual({
      agreed_by: 'RECIPIENT',
      receiver: { name: 'Esi Owusu', phone: '024 400 0111' },
    });
    // The official number is the order's and no call replaces it: nothing of the body names a recipient.
    expect(Object.keys(body).toSorted()).toEqual([
      'agreement',
      'contact_version',
      'corrected_address',
      'outcome',
    ]);
  });

  // Break caught (B9-01): the recipient recorded as agreeing for someone who was not the recipient: who agreed is always the recipient on this form.
  it('always says the recipient agreed', () => {
    const body = bodyOf(buildAttempt(form({ ...place, routeWorkable: true }), VERSION, REASONS));
    expect(body.agreement?.agreed_by).toBe('RECIPIENT');
    expect(JSON.stringify(body)).not.toMatch(/DESIGNATED_RECEIVER|receiver_contact_id/);
  });

  // Break caught: an amount of nothing (told as GHS 0) dropped as if it were not typed.
  it('keeps an amount of nothing, which is an amount, and leaves out a blank one', () => {
    expect(
      bodyOf(buildAttempt(form({ ...place, amountTold: '0' }), VERSION, REASONS)).agreement,
    ).toEqual({ agreed_by: 'RECIPIENT', amount_due_minor: 0 });
    expect(
      Object.keys(bodyOf(buildAttempt(form({ ...place, amountTold: '   ' }), VERSION, REASONS))),
    ).not.toContain('agreement');
  });

  // Break caught: a place sent for an address correction with a missing address because the agreement was filled instead.
  it('still needs the address, whatever else was agreed', () => {
    expect(
      buildAttempt(
        form({ outcome: 'address_correction', routeWorkable: true, amountTold: '35' }),
        VERSION,
        REASONS,
      ),
    ).toEqual({ errors: { address: CALL_FORM_WORDS.address } });
  });

  // Break caught: a new day with a new place sent without what was agreed for the place, so the day moves and the place waits for Ops.
  it('sends a new day with a new place and the agreement of that place together', () => {
    expect(
      buildAttempt(
        form({
          outcome: 'reschedule',
          requestedDate: '2026-12-21',
          addressText: '9 Palm Close',
          routeWorkable: true,
          amountTold: '35',
        }),
        VERSION,
        REASONS,
      ),
    ).toEqual({
      body: {
        contact_version: VERSION,
        outcome: 'reschedule',
        requested_date: '2026-12-21',
        corrected_address: { address: '9 Palm Close' },
        agreement: { agreed_by: 'RECIPIENT', route_workable: true, amount_due_minor: 3500 },
      },
    });
  });

  // Break caught: a day alone sent with a place's agreement: a route tick left on under another outcome, or a place that was typed and then cleared, carried into a call that has no place.
  it('sends a new day alone with no address and no place agreement, whatever the route tick still holds', () => {
    const body = bodyOf(
      buildAttempt(
        form({
          outcome: 'reschedule',
          requestedDate: '2026-12-21',
          routeWorkable: true,
          landmark: 'By the school',
        }),
        VERSION,
        REASONS,
      ),
    );
    expect(body).toEqual({
      contact_version: VERSION,
      outcome: 'reschedule',
      requested_date: '2026-12-21',
    });
  });

  // Break caught: a receiver or an amount told with a plain new day dropped, or sent as if they were about a place.
  it('may send the receiver and the amount told with a day alone, and never that the route reaches a place', () => {
    const body = bodyOf(
      buildAttempt(
        form({
          outcome: 'reschedule',
          requestedDate: '2026-12-21',
          routeWorkable: true,
          receiverName: 'Esi Owusu',
          receiverPhone: '0244000111',
          amountTold: '35',
        }),
        VERSION,
        REASONS,
      ),
    );
    expect(body.agreement).toEqual({
      agreed_by: 'RECIPIENT',
      receiver: { name: 'Esi Owusu', phone: '0244000111' },
      amount_due_minor: 3500,
    });
    expect(Object.keys(body)).not.toContain('corrected_address');
  });

  // Break caught: a figure that is not an amount read as one (a space inside it, a sign, an exponent, a third decimal, a thousands comma), or a half-written receiver sent.
  it.each(['3 5', '-1', '1e3', '35.123', '1,000', 'thirty'])(
    'refuses an amount typed as %j, under every outcome that carries an agreement',
    (amountTold) => {
      for (const outcome of ['confirmed', 'address_correction', 'reschedule'] as const) {
        expect(
          buildAttempt(
            form({ outcome, amountTold, addressText: '9 Palm Close', requestedDate: '2026-12-21' }),
            VERSION,
            REASONS,
          ),
          outcome,
        ).toEqual({ errors: { amountTold: CALL_FORM_WORDS.amountTold } });
      }
    },
  );

  it('refuses a receiver with a name and no number, a number and no name, and a number that is not one, under every outcome that carries an agreement', () => {
    for (const outcome of ['confirmed', 'address_correction', 'reschedule'] as const) {
      const base = { outcome, addressText: '9 Palm Close', requestedDate: '2026-12-21' } as const;
      expect(
        buildAttempt(form({ ...base, receiverName: 'Esi' }), VERSION, REASONS),
        outcome,
      ).toEqual({ errors: { receiverPhone: CALL_FORM_WORDS.receiverPhone } });
      expect(
        buildAttempt(form({ ...base, receiverPhone: '0244000111' }), VERSION, REASONS),
        outcome,
      ).toEqual({ errors: { receiverName: CALL_FORM_WORDS.receiverName } });
      expect(
        buildAttempt(form({ ...base, receiverName: 'Esi', receiverPhone: '12' }), VERSION, REASONS),
        outcome,
      ).toEqual({ errors: { receiverPhone: CALL_FORM_WORDS.receiverPhone } });
    }
  });
});

describe('what a form holds that is not about the outcome chosen', () => {
  // Break caught (B9-01): a call that did not get through carrying an agreement, a place or a day typed before the officer changed their mind.
  it('sends a call that did not get through with its reason and its note and nothing else', () => {
    expect(buildAttempt(form({ ...EVERYTHING, outcome: 'unreachable' }), VERSION, REASONS)).toEqual(
      {
        body: {
          contact_version: VERSION,
          outcome: 'unreachable',
          reason_code: 'NO_ANSWER',
          note: 'Spoke to her',
        },
      },
    );
  });

  // Break caught (B9-01): a confirmed call carrying the address, the day or the reason of another outcome, so that a confirmation moves a parcel.
  it('sends a confirmed call with no address, no day, no reason and no route tick', () => {
    const body = bodyOf(
      buildAttempt(form({ ...EVERYTHING, outcome: 'confirmed' }), VERSION, REASONS),
    );
    expect(body).toEqual({
      contact_version: VERSION,
      outcome: 'confirmed',
      note: 'Spoke to her',
      refined_location_note: 'Office reception',
      agreement: {
        agreed_by: 'RECIPIENT',
        receiver: { name: 'Esi Owusu', phone: '0244000111' },
        amount_due_minor: 3550,
      },
    });
  });

  // Break caught (B9-01): an address correction carrying a day, a reason or a place note from another outcome.
  it('sends an address correction with no day, no reason and no place note', () => {
    const body = bodyOf(
      buildAttempt(form({ ...EVERYTHING, outcome: 'address_correction' }), VERSION, REASONS),
    );
    expect(body).toEqual({
      contact_version: VERSION,
      outcome: 'address_correction',
      note: 'Spoke to her',
      corrected_address: { address: '9 Palm Close', landmark: 'By the school' },
      agreement: {
        agreed_by: 'RECIPIENT',
        receiver: { name: 'Esi Owusu', phone: '0244000111' },
        route_workable: true,
        amount_due_minor: 3550,
      },
    });
  });

  // Break caught (B9-01): a reschedule carrying a reason or a place note from another outcome.
  it('sends a new day with no reason and no place note', () => {
    const body = bodyOf(
      buildAttempt(form({ ...EVERYTHING, outcome: 'reschedule' }), VERSION, REASONS),
    );
    expect(Object.keys(body).toSorted()).toEqual([
      'agreement',
      'contact_version',
      'corrected_address',
      'note',
      'outcome',
      'requested_date',
    ]);
  });
});

describe('a form with nothing in it', () => {
  // Break caught: a form with a character in it counted as empty, so that its first change takes a version again, or one with nothing in it counted as begun.
  it('is the form with nothing chosen and nothing typed, and no other', () => {
    expect(isEmptyCallForm(EMPTY_CALL_FORM)).toBe(true);
    expect(isEmptyCallForm({ ...EMPTY_CALL_FORM })).toBe(true);
    for (const [key, value] of Object.entries({
      outcome: 'confirmed',
      reason: 'NO_ANSWER',
      note: 'x',
      requestedDate: '2026-12-21',
      addressText: 'x',
      landmark: 'x',
      refinedPlace: 'x',
      receiverName: 'x',
      receiverPhone: '1',
      amountTold: '1',
      routeWorkable: true,
    })) {
      expect(isEmptyCallForm({ ...EMPTY_CALL_FORM, [key]: value }), key).toBe(false);
    }
  });
});

describe('what a call was about', () => {
  const view = (more: Record<string, unknown> = {}) => {
    const parsed = parseRecord(record(more));
    if (parsed === undefined) throw new Error('The record of the fixture was refused.');
    return parsed;
  };

  // Break caught (B9-02): a call tied to the number, the place and the day as they stand now and not as they stood when the officer began.
  it('takes the version, the number, the place and the day from the record as it reads', () => {
    expect(callBasisOf(view())).toEqual({
      version: '4d5e6f70-8192-4d0e-9f2a-3b4c5d6e7f80',
      about: {
        phone: '+233240123567',
        place: '12 Palm Road, Accra, Opposite the pharmacy',
        day: '2026-12-19',
      },
    });
  });

  // Break caught (B9-02): a draft taken for out of date when nothing moved, or a form with no call begun taken for out of date by a version it never had.
  it('is out of date only when a draft that began has another version than the record', () => {
    const basis = callBasisOf(view());
    expect(draftIsStale(undefined, view())).toBe(false);
    expect(draftIsStale(basis, view())).toBe(false);
    expect(
      draftIsStale(basis, view({ contact_version: '5e6f7081-92a3-4e1f-8a3b-4c5d6e7f8091' })),
    ).toBe(true);
  });

  // Break caught (B9-02): a warning that says nothing changed when the number did, or names a fact that did not change.
  it('says what changed, then and now, and only what changed', () => {
    const then = callBasisOf(view());
    const now = view({
      contact_version: '5e6f7081-92a3-4e1f-8a3b-4c5d6e7f8091',
      card: fullCard({
        recipient_phone: '+233244999888',
        committed_date: '2026-12-21',
        destination: location('9 Palm Close, Accra'),
      }),
    });
    expect(detailsChangedSince(then, now)).toEqual([
      { what: 'number', then: '+233240123567', now: '+233244999888' },
      {
        what: 'place',
        then: '12 Palm Road, Accra, Opposite the pharmacy',
        now: '9 Palm Close, Accra, Opposite the pharmacy',
      },
      { what: 'day', then: '2026-12-19', now: '2026-12-21' },
    ]);
    expect(
      detailsChangedSince(
        then,
        view({
          contact_version: '5e6f7081-92a3-4e1f-8a3b-4c5d6e7f8091',
          card: fullCard({ recipient_phone: '+233244999888' }),
        }),
      ),
    ).toEqual([{ what: 'number', then: '+233240123567', now: '+233244999888' }]);
  });

  // Break caught (B9-02): a version that moved for a reason the officer cannot see (who pays) told as a change of the number or the place.
  it('says nothing of the number, the place or the day when none of them moved', () => {
    expect(
      detailsChangedSince(
        callBasisOf(view()),
        view({ contact_version: '5e6f7081-92a3-4e1f-8a3b-4c5d6e7f8091' }),
      ),
    ).toEqual([]);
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
    expect(pesewasOf('3 5')).toBeUndefined();
    expect(pesewasOf('')).toBeUndefined();
  });
});
