import { describe, expect, it } from 'vitest';

import { ATTEMPT_OUTCOMES, parseRecord } from '../../../../platform/dispatch/confirmation-shape';
import { CALL_WORDS } from '../../../../platform/problem/dispatch-copy';
import { fullCard, location, record } from '../../../../test-support/confirmation-fixture';
import {
  buildAttempt,
  CALL_CHOICES,
  CALL_FORM_WORDS,
  callBasisOf,
  changeCallForm,
  detailsChangedSince,
  draftIsStale,
  EMPTY_CALL_FORM,
  isEmptyCallForm,
  pesewasOf,
  reviewCallEvidence,
  type CallForm,
} from './call-form-model';

const VERSION = '4d5e6f70-8192-4d0e-9f2a-3b4c5d6e7f80';
const REASONS = [
  { code: 'NO_ANSWER', label: 'No answer', requiresNote: false },
  { code: 'THIRD_PARTY_ANSWERED', label: 'Someone else answered', requiresNote: true },
];
/**
 * A form of the tests. **A figure typed with no answer is given the recipient's yes**, because the tests of the body's shape (whole pesewas, which outcome carries what) are about the figure; the rule that a quote is no
 * consent has its own tests below, which give the answer themselves.
 */
const form = (more: Partial<CallForm>): CallForm => ({
  ...EMPTY_CALL_FORM,
  ...(more.amountTold !== undefined && more.amountTold.trim() !== ''
    ? { amountAnswer: 'AGREED' as const }
    : {}),
  ...more,
});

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
        address: '12 Palm Road, Accra',
        landmark: 'Opposite the pharmacy',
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

  // Break caught (Batch 13, B1): a landmark at the same address told as a change of the place, or an address change told as a landmark.
  it('tells another landmark at the same address as a change of the landmark, and another address as a change of the place', () => {
    const then = callBasisOf(view());
    const landmarkOnly = view({
      contact_version: '5e6f7081-92a3-4e1f-8a3b-4c5d6e7f8091',
      card: fullCard({
        destination: { address: '12 Palm Road, Accra', landmark: 'By the church' },
      }),
    });
    expect(detailsChangedSince(then, landmarkOnly)).toEqual([
      { what: 'landmark', then: 'Opposite the pharmacy', now: 'By the church' },
    ]);
    const landmarkTakenOut = view({
      contact_version: '5e6f7081-92a3-4e1f-8a3b-4c5d6e7f8091',
      card: fullCard({ destination: { address: '12 Palm Road, Accra' } }),
    });
    expect(detailsChangedSince(then, landmarkTakenOut)).toEqual([
      { what: 'landmark', then: 'Opposite the pharmacy', now: '' },
    ]);
    const anotherAddress = view({
      contact_version: '5e6f7081-92a3-4e1f-8a3b-4c5d6e7f8091',
      card: fullCard({
        destination: { address: '9 Palm Close, Accra', landmark: 'By the church' },
      }),
    });
    expect(detailsChangedSince(then, anotherAddress)).toEqual([
      {
        what: 'place',
        then: '12 Palm Road, Accra, Opposite the pharmacy',
        now: '9 Palm Close, Accra, By the church',
      },
    ]);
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

/**
 * **A call that reached the recipient and agreed nothing** (Batch 11, finding 01 of the independent review of Batch 10). The recipient answered, and the route cannot do what they ask (they leave the
 * office at 2 pm): no other day, place or person is agreed. None of the other outcomes is true of that conversation, and the form used to insist on a day. The contract takes it as a `reschedule` that
 * names no day (the API holds the parcel for Ops, moves no day and records no missed call: `place-agreement.db.test.ts`, "insists on a time and agrees no alternative"); the form says it as its own choice.
 */
describe('a call that reached the recipient and agreed nothing', () => {
  // Break caught (finding 01): the choice sent as a day nobody asked for, a refusal, a failed call or an address nobody gave, or with the note left out.
  it('is the contract’s reschedule with no day: the version, the outcome and the note, and nothing else', () => {
    const built = buildAttempt(
      form({ outcome: 'no_arrangement', note: ' Leaves the office at 2 pm ' }),
      VERSION,
      REASONS,
    );
    expect(built).toEqual({
      body: { contact_version: VERSION, outcome: 'reschedule', note: 'Leaves the office at 2 pm' },
    });
    expect(JSON.stringify(built)).not.toMatch(
      /requested_date|requested_window|window|slot|corrected_address|agreement|reason_code|refined_location_note|route_workable|amount/,
    );
  });

  // Break caught (finding 01): a parcel held with no word about why, or a note of whitespace taken for one.
  it('asks for the note, because it is all the held parcel will say of the call', () => {
    const wanted = { errors: { note: CALL_WORDS.noArrangement.noteNeeded } };
    expect(buildAttempt(form({ outcome: 'no_arrangement' }), VERSION, REASONS)).toEqual(wanted);
    expect(
      buildAttempt(form({ outcome: 'no_arrangement', note: '   ' }), VERSION, REASONS),
    ).toEqual(wanted);
  });

  // Break caught (finding 01): the day, the place, the agreement, the reason or the place it may be left of another outcome carried into a call that agreed none of them.
  it('reads none of the fields of the other outcomes, whatever the form still holds of them', () => {
    expect(
      bodyOf(buildAttempt(form({ ...EVERYTHING, outcome: 'no_arrangement' }), VERSION, REASONS)),
    ).toEqual({ contact_version: VERSION, outcome: 'reschedule', note: 'Spoke to her' });
  });

  // Break caught (finding 01): the day made optional for every reschedule, so that an officer who meant a day records none.
  it('leaves a reschedule that names a day to ask for it, whatever the note says', () => {
    expect(
      buildAttempt(form({ outcome: 'reschedule', note: 'Only after 2 pm' }), VERSION, REASONS),
    ).toEqual({ errors: { requestedDate: CALL_FORM_WORDS.requestedDate } });
    expect(
      bodyOf(
        buildAttempt(
          form({ outcome: 'reschedule', requestedDate: '2026-12-21', note: 'Only after 2 pm' }),
          VERSION,
          REASONS,
        ),
      ),
    ).toEqual({
      contact_version: VERSION,
      outcome: 'reschedule',
      requested_date: '2026-12-21',
      note: 'Only after 2 pm',
    });
  });

  // Break caught (finding 01): a fifth outcome invented for the API, or the choice added to the contract's own list, or one of the four office outcomes lost.
  it('is a choice of the form beside the four outcomes of the contract, and none is chosen for the officer', () => {
    expect(CALL_CHOICES).toEqual([
      'confirmed',
      'reschedule',
      'address_correction',
      'no_arrangement',
      'unreachable',
    ]);
    for (const outcome of ATTEMPT_OUTCOMES) expect(CALL_CHOICES).toContain(outcome);
    expect(ATTEMPT_OUTCOMES).not.toContain('no_arrangement');
    expect(EMPTY_CALL_FORM.outcome).toBeNull();
  });
});

/**
 * **What a call settled is about the place, the day and the answer it was said for** (Batch 11, finding 03). The route tick, the amount told and the receiver named are the recipient's word *about a
 * place*; the API may apply an agreed place by itself, so a tick given for the first place must never confirm a second one nobody agreed to. A change of the place (address or landmark, compared as
 * words), of the day or of the answer takes the tick away, and holds the amount and the receiver: what was typed stays on the form and is not sent until the officer says it still applies.
 */
describe('what the evidence of a call was said for', () => {
  const agreed = (more: Partial<CallForm> = {}): CallForm =>
    form({
      outcome: 'address_correction',
      addressText: '9 Palm Close',
      landmark: 'By the school',
      routeWorkable: true,
      amountTold: '35.00',
      receiverName: 'Esi Owusu',
      receiverPhone: '0244000111',
      ...more,
    });
  /** The form after the officer gave another place: the tick gone, the amount and the receiver held. */
  const held = (): CallForm => changeCallForm(agreed(), { addressText: '10 Palm Close' });

  // Break caught (finding 03): the tick of the first place sent with the second (the review's First to Second, which still sent the tick and GHS 35).
  it.each([
    ['another address', { addressText: '10 Palm Close' }],
    ['the address taken out', { addressText: '' }],
    ['another landmark', { landmark: 'By the church' }],
    ['the landmark taken out', { landmark: '' }],
  ] as const)('takes the route tick away when the place changes: %s', (_what, patch) => {
    const changed = changeCallForm(agreed(), patch);
    expect(changed.routeWorkable).toBe(false);
    expect(changed.routeCleared).toBe(true);
  });

  // Break caught (finding 03): a tick lost for a space typed after the address, so that the officer must tick again for nothing.
  it('keeps the tick when the place is only spaced differently', () => {
    for (const patch of [{ addressText: '  9   Palm Close ' }, { landmark: 'By   the school  ' }]) {
      const changed = changeCallForm(agreed(), patch);
      expect(changed.routeWorkable, JSON.stringify(patch)).toBe(true);
      expect(changed.routeCleared).toBe(false);
      expect(changed.amountUnreviewed).toBe(false);
      expect(changed.receiverUnreviewed).toBe(false);
    }
  });

  // Break caught (finding 03): the first day chosen, or another day, taking nothing back: a route that reached the place on one day is not told reached on another.
  it('takes the route tick away when the day changes, the first day chosen included', () => {
    const noDay = agreed({ outcome: 'reschedule' });
    expect(changeCallForm(noDay, { requestedDate: '2026-12-21' }).routeWorkable).toBe(false);
    const day = agreed({ outcome: 'reschedule', requestedDate: '2026-12-21' });
    expect(changeCallForm(day, { requestedDate: '2026-12-22' }).routeWorkable).toBe(false);
    expect(changeCallForm(day, { requestedDate: '2026-12-21' }).routeWorkable).toBe(true);
  });

  // Break caught (finding 03): the answer changed (a call that gave a place becoming one that gave a day) with the evidence of the first still on it.
  it('takes the route tick away when the answer changes', () => {
    const changed = changeCallForm(agreed(), { outcome: 'reschedule' });
    expect(changed.routeWorkable).toBe(false);
    expect(changed.amountUnreviewed).toBe(true);
    expect(changed.receiverUnreviewed).toBe(true);
  });

  // Break caught (finding 03): the old tick restored by clearing the address and typing the same one again, or by choosing the first answer again: the old evidence confirming the replacement by itself.
  it('never gives the tick back: not for the same address typed again, not for the same answer chosen again', () => {
    const cleared = changeCallForm(agreed(), { addressText: '' });
    const typedAgain = changeCallForm(cleared, { addressText: '9 Palm Close' });
    expect(typedAgain.addressText).toBe('9 Palm Close');
    expect(typedAgain.routeWorkable).toBe(false);

    const away = changeCallForm(agreed(), { outcome: 'confirmed' });
    const back = changeCallForm(away, { outcome: 'address_correction' });
    expect(back.addressText).toBe('9 Palm Close');
    expect(back.routeWorkable).toBe(false);
    expect(back.amountUnreviewed).toBe(true);
  });

  // Break caught (finding 03): what the officer typed thrown away by the change (the draft's useful text lost), or kept and quietly sent.
  it('keeps the amount and the receiver as typed and holds them until the officer has looked', () => {
    const changed = held();
    expect(changed).toMatchObject({
      amountTold: '35.00',
      receiverName: 'Esi Owusu',
      receiverPhone: '0244000111',
      amountUnreviewed: true,
      receiverUnreviewed: true,
    });
  });

  // Break caught (finding 03): an amount or a receiver nobody typed marked as held, so that an empty field asks to be checked.
  it('holds nothing that was not typed', () => {
    const changed = changeCallForm(
      form({ outcome: 'address_correction', addressText: '9 Palm Close', routeWorkable: true }),
      { addressText: '10 Palm Close' },
    );
    expect(changed.amountUnreviewed).toBe(false);
    expect(changed.receiverUnreviewed).toBe(false);
    expect(changed.routeCleared).toBe(true);
  });

  // Break caught (finding 03): an edit of one thing releasing the other, or an edit that does not release the thing edited (the officer stuck with a hold they have already answered by typing).
  it('takes an edit of the amount as the officer’s word for the amount alone, and the same of the receiver', () => {
    const amountEdited = changeCallForm(held(), { amountTold: '40' });
    expect(amountEdited.amountUnreviewed).toBe(false);
    expect(amountEdited.receiverUnreviewed).toBe(true);
    for (const patch of [{ receiverName: 'Esi Mensah' }, { receiverPhone: '0244000222' }]) {
      const receiverEdited = changeCallForm(held(), patch);
      expect(receiverEdited.receiverUnreviewed, JSON.stringify(patch)).toBe(false);
      expect(receiverEdited.amountUnreviewed).toBe(true);
    }
  });

  // Break caught (finding 03): a hold left on a field that was cleared, so that nothing can be sent for a field that says nothing.
  it('puts a hold down when the field it holds is cleared', () => {
    expect(changeCallForm(held(), { amountTold: '' }).amountUnreviewed).toBe(false);
    const receiver = changeCallForm(changeCallForm(held(), { receiverName: '' }), {
      receiverPhone: '',
    });
    expect(receiver.receiverUnreviewed).toBe(false);
  });

  // Break caught (finding 03): "still applies" that also gives the tick back, or that leaves a hold on.
  it('puts both holds down when the officer says they still apply, and gives no tick back', () => {
    const reviewed = reviewCallEvidence(held());
    expect(reviewed.amountUnreviewed).toBe(false);
    expect(reviewed.receiverUnreviewed).toBe(false);
    expect(reviewed.routeWorkable).toBe(false);
    expect(reviewed.amountTold).toBe('35.00');
  });

  // Break caught (finding 03): an edit that is nothing to do with the place, the day or the answer (a note, an amount) taking the tick away.
  it('takes nothing back for an edit that is not about the place, the day or the answer', () => {
    for (const patch of [{ note: 'Spoke to her' }, { amountTold: '40' }, { refinedPlace: 'x' }]) {
      const changed = changeCallForm(agreed(), patch);
      expect(changed.routeWorkable, JSON.stringify(patch)).toBe(true);
      expect(changed.routeCleared).toBe(false);
    }
  });

  // Break caught (finding 03): the first answer chosen on a form with nothing on it marked as a change of an answer.
  it('treats the first answer chosen as nothing to take back', () => {
    expect(changeCallForm(EMPTY_CALL_FORM, { outcome: 'confirmed' })).toEqual({
      ...EMPTY_CALL_FORM,
      outcome: 'confirmed',
    });
  });

  // Break caught (finding 03): a held amount or receiver sent with the call, or sent in silence.
  it('does not send a held amount or a held receiver, and says which needs a look', () => {
    expect(buildAttempt(held(), VERSION, REASONS)).toEqual({
      errors: {
        amountTold: CALL_WORDS.review.amountNeedsCheck,
        receiverName: CALL_WORDS.review.receiverNeedsCheck,
      },
    });
  });

  // Break caught (finding 03): a review that does not release what it reviewed, or one that sends the tick of the first place with it.
  it('sends what the officer says still applies, once the recipient’s yes to the amount is given again, and never the tick', () => {
    const reviewed = reviewCallEvidence(held());
    // The place changed, so the recipient's yes to the amount went with it: the figure is not ready until the officer says what the recipient said to it.
    expect(buildAttempt(reviewed, VERSION, REASONS)).toEqual({
      errors: { amountAnswer: CALL_WORDS.agreed.amountNeedsAnswer('GHS 35.00') },
    });
    const body = bodyOf(
      buildAttempt(changeCallForm(reviewed, { amountAnswer: 'AGREED' }), VERSION, REASONS),
    );
    expect(body).toEqual({
      contact_version: VERSION,
      outcome: 'address_correction',
      corrected_address: { address: '10 Palm Close', landmark: 'By the school' },
      agreement: {
        agreed_by: 'RECIPIENT',
        receiver: { name: 'Esi Owusu', phone: '0244000111' },
        amount_due_minor: 3500,
      },
    });
    expect(JSON.stringify(body)).not.toContain('route_workable');
  });

  // Break caught (finding 03): the call that took the place with nothing agreed about it refused for words the officer cleared.
  it('sends the call with no agreement when the officer has cleared what was held', () => {
    const cleared = changeCallForm(
      changeCallForm(changeCallForm(held(), { amountTold: '' }), { receiverName: '' }),
      { receiverPhone: '' },
    );
    expect(bodyOf(buildAttempt(cleared, VERSION, REASONS))).toEqual({
      contact_version: VERSION,
      outcome: 'address_correction',
      corrected_address: { address: '10 Palm Close', landmark: 'By the school' },
    });
  });

  // Break caught (finding 03): a hold that stops a call which carries no agreement at all.
  it('is no hindrance to a call that carries no agreement', () => {
    expect(
      bodyOf(
        buildAttempt({ ...held(), outcome: 'unreachable', reason: 'NO_ANSWER' }, VERSION, REASONS),
      ),
    ).toEqual({ contact_version: VERSION, outcome: 'unreachable', reason_code: 'NO_ANSWER' });
    expect(
      bodyOf(
        buildAttempt({ ...held(), outcome: 'no_arrangement', note: 'Not today' }, VERSION, REASONS),
      ),
    ).toEqual({ contact_version: VERSION, outcome: 'reschedule', note: 'Not today' });
  });
});

/**
 * Who agreed, and whether the amount was agreed (Batch 13, B1 and B2 of the second audit). **A quote is not a consent**: a figure is sent as agreed only with the recipient's yes. **A receiver the recipient named
 * earlier agrees to the place and to nothing else**, as itself and by its own contact (never a name or a number the officer typed), and only for a place that was given.
 */
describe('who agreed, and whether the amount was agreed', () => {
  const place = {
    outcome: 'address_correction',
    addressText: '9 Palm Close',
    landmark: 'By the school',
  } as const;
  const KOFI = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';

  // Break caught (B2): a quoted figure sent as an agreement, one with no answer sent, or one the recipient did not agree to sent.
  it('does not take a quote for a consent: a figure with no answer is not ready, and one that was not agreed to is not sent', () => {
    expect(
      buildAttempt(form({ ...place, amountTold: '45', amountAnswer: null }), VERSION, REASONS),
    ).toEqual({ errors: { amountAnswer: CALL_WORDS.agreed.amountNeedsAnswer('GHS 45.00') } });
    // Not agreed: the note says what was said, and no figure is an agreement.
    expect(
      buildAttempt(
        form({ ...place, amountTold: '45', amountAnswer: 'NOT_AGREED' }),
        VERSION,
        REASONS,
      ),
    ).toEqual({ errors: { note: CALL_WORDS.agreed.amountNotAgreedNote } });
    expect(
      bodyOf(
        buildAttempt(
          form({
            ...place,
            amountTold: '45',
            amountAnswer: 'NOT_AGREED',
            note: 'Told GHS 45; she wants to ask her sister',
          }),
          VERSION,
          REASONS,
        ),
      ),
    ).not.toHaveProperty('agreement');
    expect(
      bodyOf(
        buildAttempt(
          form({
            ...place,
            amountTold: '45',
            amountAnswer: 'NOT_AGREED',
            note: 'Told GHS 45; not agreed',
            routeWorkable: true,
          }),
          VERSION,
          REASONS,
        ),
      ).agreement,
    ).toEqual({ agreed_by: 'RECIPIENT', route_workable: true });
    // Agreed: the figure, in whole pesewas.
    expect(
      bodyOf(
        buildAttempt(
          form({ ...place, amountTold: '45', amountAnswer: 'AGREED' }),
          VERSION,
          REASONS,
        ),
      ).agreement,
    ).toEqual({ agreed_by: 'RECIPIENT', amount_due_minor: 4500 });
  });

  // Break caught (B2): the answer about one figure, place, day, outcome or speaker carried to another.
  it('takes the answer away when the figure, the place, the day, the outcome or the speaker changes, and never gives it back', () => {
    const answered = changeCallForm(
      form({ ...place, amountTold: '45', routeWorkable: true, amountAnswer: null }),
      { amountAnswer: 'AGREED' },
    );
    expect(answered.amountAnswer).toBe('AGREED');
    for (const patch of [
      { amountTold: '46' },
      { addressText: '10 Palm Close' },
      { requestedDate: '2026-12-22' },
      { outcome: 'reschedule' as const },
      { speakerId: KOFI },
    ]) {
      expect(changeCallForm(answered, patch).amountAnswer, JSON.stringify(patch)).toBeNull();
    }
    // A space typed after the address is no change of place.
    expect(changeCallForm(answered, { addressText: '  9   Palm Close ' }).amountAnswer).toBe(
      'AGREED',
    );
    // The review of what is held does not answer for the officer.
    const held = changeCallForm(answered, { addressText: '10 Palm Close' });
    expect(reviewCallEvidence(held).amountAnswer).toBeNull();
  });

  // Break caught (B1): a receiver's word sent as the recipient's, or with the recipient's own fields.
  it('sends a receiver the recipient named as the one who agreed, for the place, and nothing a receiver may not agree to', () => {
    const body = bodyOf(
      buildAttempt(
        form({
          ...place,
          speakerId: KOFI,
          routeWorkable: true,
          amountTold: '45',
          amountAnswer: 'AGREED',
          receiverName: 'Esi',
          receiverPhone: '0244000111',
        }),
        VERSION,
        REASONS,
      ),
    );
    expect(body.agreement).toEqual({
      agreed_by: 'DESIGNATED_RECEIVER',
      receiver_contact_id: KOFI,
      route_workable: true,
    });
    expect(JSON.stringify(body)).not.toContain('amount_due_minor');
    expect(JSON.stringify(body)).not.toContain('"receiver"');
    // Nothing ticked (Batch 14, item 02): whether the route can take the place is a decision still to be made, and who spoke is kept all the same. The route is not sent, so the server holds the request for Ops, as the
    // receiver's, and nothing is applied or told as accepted.
    expect(
      bodyOf(buildAttempt(form({ ...place, speakerId: KOFI }), VERSION, REASONS)).agreement,
    ).toEqual({ agreed_by: 'DESIGNATED_RECEIVER', receiver_contact_id: KOFI });
  });

  // Break caught (B1; Batch 14, item 02): the receiver's authority carried to a call that gave nothing to agree to, and a receiver's day forgotten, so that the server took it for the recipient's.
  it('takes a receiver as the speaker for a place or a day that was asked for, and for no confirmed call', () => {
    expect(
      bodyOf(
        buildAttempt(
          form({ outcome: 'confirmed', speakerId: KOFI, routeWorkable: true }),
          VERSION,
          REASONS,
        ),
      ),
    ).not.toHaveProperty('agreement');
    // A day alone: the receiver spoke, the route is about a place and is not sent, and the day is asked as the receiver's.
    const day = bodyOf(
      buildAttempt(
        form({
          outcome: 'reschedule',
          requestedDate: '2026-12-21',
          speakerId: KOFI,
          routeWorkable: true,
        }),
        VERSION,
        REASONS,
      ),
    );
    expect(day.requested_date).toBe('2026-12-21');
    expect(day.agreement).toEqual({ agreed_by: 'DESIGNATED_RECEIVER', receiver_contact_id: KOFI });
    // The recipient's own day, with nothing agreed, sends no agreement.
    expect(
      bodyOf(
        buildAttempt(
          form({ outcome: 'reschedule', requestedDate: '2026-12-21' }),
          VERSION,
          REASONS,
        ),
      ),
    ).not.toHaveProperty('agreement');
  });

  // Break caught (B1): a change of who spoke carrying the tick, the amount and the receiver of the other speaker.
  it('takes the tick away and holds the amount and the receiver when who spoke changes, and gives nothing back', () => {
    const recipient = form({
      ...place,
      routeWorkable: true,
      amountTold: '45',
      receiverName: 'Esi',
      receiverPhone: '0244000111',
    });
    const receiver = changeCallForm(recipient, { speakerId: KOFI });
    expect(receiver).toMatchObject({
      routeWorkable: false,
      routeCleared: true,
      amountUnreviewed: true,
      receiverUnreviewed: true,
    });
    const back = changeCallForm(receiver, { speakerId: null });
    expect(back.routeWorkable).toBe(false);
    expect(back.amountUnreviewed).toBe(true);
  });
});

/**
 * **Who answered a call that agreed nothing** (the independent review of PR #158, finding 3; contract 5.210.0): a receiver the recipient named who answered *No arrangement agreed* is sent as who answered
 * (`answered_by`, by its contact) beside the note and nothing else. It is no agreement. The question is not the one who agreed to a place or a day asks, so a receiver chosen for one is let go when the answer becomes the other.
 */
describe('who answered a call that agreed nothing', () => {
  const ANSWERER = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';

  // Break caught: a receiver who answered recorded as the one who agreed (an agreement, a day, a place), or lost from the body.
  it('is sent as who answered, with the note and no agreement, day or place', () => {
    const built = buildAttempt(
      form({ outcome: 'no_arrangement', note: 'Kofi answered', speakerId: ANSWERER }),
      VERSION,
      REASONS,
    );
    expect(built).toEqual({
      body: {
        contact_version: VERSION,
        outcome: 'reschedule',
        note: 'Kofi answered',
        answered_by: { receiver_contact_id: ANSWERER },
      },
    });
    expect(JSON.stringify(built)).not.toMatch(
      /agreement|agreed_by|requested_date|corrected_address/,
    );
  });

  // Break caught: a receiver chosen and sent under an answer that does not ask who answered.
  it('is sent under no other answer', () => {
    for (const outcome of [
      'confirmed',
      'unreachable',
      'reschedule',
      'address_correction',
    ] as const) {
      const body = bodyOf(
        buildAttempt(
          form({
            outcome,
            speakerId: ANSWERER,
            note: 'x',
            reason: 'NO_ANSWER',
            requestedDate: '2026-12-21',
            addressText: '9 Palm Close',
          }),
          VERSION,
          REASONS,
        ),
      );
      expect(body, outcome).not.toHaveProperty('answered_by');
    }
  });

  // Break caught: a receiver chosen as the one who agreed to a place kept, unasked, as the one who answered a call that agreed nothing (or the other way).
  it('lets go a receiver chosen for the other question, and keeps one chosen for this answer', () => {
    const agreed = changeCallForm(
      form({ outcome: 'address_correction', addressText: '9 Palm Close' }),
      {
        speakerId: ANSWERER,
      },
    );
    expect(agreed.speakerId).toBe(ANSWERER);
    expect(changeCallForm(agreed, { outcome: 'no_arrangement' }).speakerId).toBeNull();
    const answered = changeCallForm(
      changeCallForm(EMPTY_CALL_FORM, { outcome: 'no_arrangement' }),
      {
        speakerId: ANSWERER,
      },
    );
    expect(answered.speakerId).toBe(ANSWERER);
    expect(changeCallForm(answered, { note: 'Kofi answered' }).speakerId).toBe(ANSWERER);
    expect(changeCallForm(answered, { outcome: 'address_correction' }).speakerId).toBeNull();
    expect(changeCallForm(answered, { outcome: 'confirmed' }).speakerId).toBeNull();
  });
});
