import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  attempt,
  exception,
  extensionOffer,
  fullCard,
  heldParcel,
  maskedCard,
  queueItem,
  record,
  recordHeldForArrangement,
  recordHeldForOps,
} from '../../test-support/confirmation-fixture';
import {
  parseConfirmationItem,
  parseConfirmationPage,
  parseContactException,
  parseHeldPage,
  parseHeldParcel,
  parseMorningNotice,
  parseRecipientSearch,
  parseRecord,
  parseRunOptions,
  reachedWithNoArrangement,
} from './confirmation-shape';

/**
 * What the confirmation screens believe of an answer (`confirmation-shape.ts`): **a list never carries a number in full**, no caller is named that the API did not name, an answer that is not the
 * API's is refused whole, and the search keeps the calls before departure and nothing else.
 */
describe('a list of the queue', () => {
  it('reads a parcel with its masked card, its day, its caller and what the queue says of it', () => {
    const item = parseConfirmationItem(
      queueItem({
        current_caller: {
          actor_type: 'OPS',
          mine: true,
          claimed_at: '2026-12-19T08:30:00.000Z',
          expires_at: '2026-12-19T08:40:00.000Z',
          takeover: false,
          name: 'A name nobody gave',
        },
        delivery_day: {
          date: '2026-12-19',
          call_required: true,
          confirmed_by_rider: false,
          confirmed_by_ops: false,
          carry_paths: ['NOBODY_REACHED'],
          carry_holds: [],
          qualifying_attempt_ids: [],
        },
      }),
    );
    expect(item?.card.recipient_phone_hint).toBe('+233 ***** 567');
    expect(item?.current_caller).toEqual({
      actor_type: 'OPS',
      mine: true,
      claimed_at: '2026-12-19T08:30:00.000Z',
      expires_at: '2026-12-19T08:40:00.000Z',
      takeover: false,
    });
    expect(JSON.stringify(item)).not.toContain('A name nobody gave');
    expect(item?.delivery_day?.carry_paths).toEqual(['NOBODY_REACHED']);
  });

  // Break caught: a list that draws a whole number because the answer carried one.
  it('refuses a card that carries a number in full, or a hint that holds one', () => {
    expect(
      parseConfirmationItem(
        queueItem({ card: { ...maskedCard(), recipient_phone: '+233240123567' } }),
      ),
    ).toBeUndefined();
    expect(
      parseConfirmationItem(
        queueItem({ card: maskedCard({ recipient_phone_hint: '+233240123567' }) }),
      ),
    ).toBeUndefined();
    expect(
      parseConfirmationItem(
        queueItem({ card: maskedCard({ recipient_phone_hint: '024 012 3567' }) }),
      ),
    ).toBeUndefined();
    expect(
      parseConfirmationItem(
        queueItem({ card: maskedCard({ recipient_phone_hint: '+233 ***** 567' }) }),
      ),
    ).toBeDefined();
  });

  it('refuses a parcel of another order than its card, a state that is not one and a caller of a type that is not one', () => {
    expect(
      parseConfirmationItem(
        queueItem({ card: maskedCard({ order_id: '9a9a9a9a-9a9a-4a9a-8a9a-9a9a9a9a9a9a' }) }),
      ),
    ).toBeUndefined();
    expect(parseConfirmationItem(queueItem({ state: 'DONE' }))).toBeUndefined();
    expect(
      parseConfirmationItem(
        queueItem({
          current_caller: {
            actor_type: 'VENDOR',
            mine: false,
            claimed_at: '2026-12-19T08:30:00.000Z',
            expires_at: '2026-12-19T08:40:00.000Z',
            takeover: false,
          },
        }),
      ),
    ).toBeUndefined();
  });

  it('reads the counts of the views as the server gave them, and refuses a list with a missing count', () => {
    const page = parseConfirmationPage({
      items: [],
      next_page_token: null,
      counts_by_view: { needs_ops: 2, on_hold: 1, rider_calls: 3, confirmed: 4, all: 9 },
      read_at: '2026-12-19T08:30:00.000Z',
    });
    expect(page?.counts_by_view).toEqual({
      needs_ops: 2,
      on_hold: 1,
      rider_calls: 3,
      confirmed: 4,
      all: 9,
    });
    expect(
      parseConfirmationPage({ items: [], next_page_token: null, counts_by_view: { needs_ops: 2 } }),
    ).toBeUndefined();
    expect(parseConfirmationPage({ items: [{}], next_page_token: null })).toBeUndefined();
    expect(parseConfirmationPage('not a list')).toBeUndefined();
  });
});

describe('the record', () => {
  it('reads the number to dial and the calls, a superseded one marked', () => {
    const view = parseRecord(record({ confirmation_attempts: [attempt({ superseded: true })] }));
    expect(view?.card.recipient_phone).toBe('+233240123567');
    expect(view?.confirmation_attempts[0]?.superseded).toBe(true);
  });

  it('refuses a record with no number to dial', () => {
    expect(parseRecord(record({ card: maskedCard() }))).toBeUndefined();
  });

  describe('a call that reached the recipient and agreed nothing (Batch 11, finding 01)', () => {
    const calls = (...more: Record<string, unknown>[]) =>
      parseRecord(
        record({
          confirmation_attempts: more.map((each, index) =>
            attempt({
              attempt_id: `a1a2a3a4-b1b2-4c1c-8d1d-${index.toString(16).padStart(12, '0')}`,
              ...each,
            }),
          ),
        }),
      )?.confirmation_attempts ?? [];

    // Break caught (finding 01): a call told as one that agreed nothing because it carried no day (a call that did not get through, a confirmed one, an address given), or one that named a day told as none.
    it('is a reschedule that names no day, and no other call', () => {
      const [nothing, dated, confirmed, address, missed] = calls(
        { outcome: 'reschedule', reason_code: null, reason_label: null, requested_date: null },
        {
          outcome: 'reschedule',
          reason_code: null,
          reason_label: null,
          requested_date: '2026-12-21',
        },
        { outcome: 'confirmed', reason_code: null, reason_label: null, requested_date: null },
        { outcome: 'address_correction', reason_code: null, reason_label: null },
        {},
      );
      expect(
        [nothing, dated, confirmed, address, missed].map((each) =>
          each === undefined ? undefined : reachedWithNoArrangement(each),
        ),
      ).toEqual([true, false, false, false, false]);
    });

    // Break caught (finding 01): a call whose day the record leaves out (the contract's field is optional) taken for one that named a day.
    it('is read from a record that leaves the day out, as one that names none', () => {
      const [call] = calls({
        outcome: 'reschedule',
        reason_code: null,
        reason_label: null,
        requested_date: undefined,
      });
      expect(call?.requested_date).toBeNull();
      expect(call !== undefined && reachedWithNoArrangement(call)).toBe(true);
    });
  });

  describe('the history of its calls (B9-06)', () => {
    const idOf = (index: number): string =>
      `a1a2a3a4-b1b2-4c1c-8d1d-${index.toString(16).padStart(12, '0')}`;
    const calls = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        attempt({
          attempt_id: idOf(index),
          attempted_at: new Date(Date.UTC(2026, 11, 1, 8, 0, index)).toISOString(),
          note: `Call ${String(index + 1)}`,
        }),
      );

    // Break caught (B9-06): a record that holds more than 100 calls refused whole, so that a parcel called many times cannot be opened to be called again, and the API's history (which has no limit) is hidden.
    it.each([0, 1, 100, 101, 250])('keeps every call of a history of %i', (count) => {
      const view = parseRecord(record({ confirmation_attempts: calls(count) }));
      expect(view?.confirmation_attempts).toHaveLength(count);
      expect(view?.confirmation_attempts.at(-1)?.note ?? null).toBe(
        count === 0 ? null : `Call ${String(count)}`,
      );
    });

    // Break caught (B9-06): the cap taken away and the check of each call taken away with it, so that a malformed call past the hundredth is believed.
    it.each([
      ['the first', 0, 101],
      ['the hundredth', 99, 101],
      ['the hundred and first', 100, 101],
      ['the last of 250', 249, 250],
    ])('still refuses the whole record for a malformed call, %s', (_place, at, count) => {
      const list = calls(count);
      list[at] = attempt({ attempt_id: idOf(at), outcome: 'made_up' });
      expect(parseRecord(record({ confirmation_attempts: list }))).toBeUndefined();
    });
  });

  it('reads every state of the morning text, and refuses a state that is not one', () => {
    for (const state of [
      'QUEUED',
      'ACCEPTED',
      'DELIVERED',
      'SUPPRESSED',
      'FAILED',
      'UNCERTAIN',
      'BLOCKED',
      'NOT_CONFIGURED',
      'NOT_DUE',
      'DUE',
      'MISSED',
    ]) {
      expect(
        parseMorningNotice({ service_date: '2026-12-19', state, may_send_now: false })?.state,
      ).toBe(state);
    }
    expect(parseMorningNotice({ state: 'SENT', may_send_now: false })).toBeUndefined();
    expect(parseMorningNotice(null)).toBeNull();
    // The server's decision is required: a record that does not say whether the text may go now is refused, and a missing answer is never a yes.
    expect(parseMorningNotice({ service_date: '2026-12-19', state: 'NOT_DUE' })).toBeUndefined();
    expect(
      parseMorningNotice({ service_date: '2026-12-19', state: 'NOT_DUE', may_send_now: 'yes' }),
    ).toBeUndefined();
    expect(
      parseMorningNotice({ service_date: '2026-12-19', state: 'NOT_DUE', may_send_now: true }),
    ).toMatchObject({ may_send_now: true });
  });
});

/**
 * A number typed into the words of a parcel (B9-07). **A staff list draws no number in full, and a number is as much a number typed into a name or an address as it is a field of its own**: the free text
 * of every list the judges read (the queue, the held and escalated parcels, the search) is masked by the platform's one rule (`mask-numbers.ts`, held equal to the API's), and the authorised record of one
 * parcel's call, which is where a number is dialled from, is not.
 */
describe('a number typed into the words of a parcel', () => {
  const NAME = 'Ama Mensah 024/412/3456';
  const ADDRESS = 'Plot 4, Spintex Road, call 024    412     3456 first';
  const LANDMARK = 'Opposite the mosque, +233 24 412 3456';
  const NOTE = 'Leave it with Kofi 0201234567';
  const MASKED_NAME = 'Ama Mensah *******456';
  const MASKED_ADDRESS = 'Plot 4, Spintex Road, call *******456 first';
  const MASKED_LANDMARK = 'Opposite the mosque, *********456';
  const MASKED_NOTE = 'Leave it with Kofi *******567';
  const typedCard = {
    recipient_name: NAME,
    sender_name: 'Demo Fabrics 024/412/3456',
    destination: { address: ADDRESS, landmark: LANDMARK },
    refined_location_note: NOTE,
  };

  // Break caught (B9-07): a number typed into a name, an address or a note read off the queue, off the label of a control or off a row's card, because only the field made for a number was kept from the list.
  it('is masked in the words of a parcel of the queue', () => {
    const item = parseConfirmationItem(
      queueItem({
        card: maskedCard(typedCard),
        last_reason_label: 'Went to voicemail, rang 0244123456',
        queue: {
          views: ['NEEDS_OPS'],
          record_version: 'v1',
          sender_follow_up: false,
          disputed: false,
          released: false,
          rider: { id: '8a1d2c3e-4f50-4a6b-8c7d-9e0f1a2b3c4d', name: 'Kwame 0244123456' },
        },
      }),
    );
    expect(item?.card.recipient_name).toBe(MASKED_NAME);
    expect(item?.card.sender_name).toBe('Demo Fabrics *******456');
    expect(item?.card.destination).toEqual({ address: MASKED_ADDRESS, landmark: MASKED_LANDMARK });
    expect(item?.card.refined_location_note).toBe(MASKED_NOTE);
    expect(item?.last_reason_label).toBe('Went to voicemail, rang *******456');
    expect(item?.queue?.rider?.name).toBe('Kwame *******456');
    expect(JSON.stringify(item)).not.toMatch(
      /0244123456|024\/412|\+233 24 412|0201234567|412 {2,}/,
    );
  });

  // Break caught (B9-07): the rule so wide on a list that the order code, the zone, the day, the price or an ordinary address is changed.
  it('leaves the order code, the zone, the day, the price, a house number and an ordinary note of a list as they were', () => {
    // Digits a place has that are no number: a shop, a year in a name, a zone, a gate, a plot, a bus stop, an amount, a time and a day.
    const ordinary = {
      recipient_name: 'Ama Mensah (Shop 12)',
      sender_name: 'Demo Fabrics 2020 Ltd',
      zone_name: 'Spintex Zone 4',
      refined_location_note: 'Gate 3, behind block 7, GHS 35.00 due at 10:30 on 2026-12-19',
      destination: {
        address: 'House 12, Oxford Street, Osu',
        landmark: 'Plot 4 Block 7, near the 37 bus stop',
      },
    };
    const item = parseConfirmationItem(queueItem({ card: maskedCard(ordinary) }));
    expect(item?.card).toEqual({ ...parseMaskedCardOfFixture(), ...ordinary });
    expect(item?.card.order_code).toBe('ACC-OR-7KQ2MZ');
    expect(item?.card.committed_date).toBe('2026-12-19');
    expect(item?.card.amount_due_minor).toBe(3500);
    expect(item?.card.recipient_phone_hint).toBe('+233 ***** 567');
  });

  // Break caught (B9-07): text the API has already masked masked again into something else (a star run read as a number, or a hint made longer).
  it('is the same when the server has masked it already', () => {
    const once = parseConfirmationItem(queueItem({ card: maskedCard(typedCard) }));
    const twice = parseConfirmationItem(
      queueItem({
        card: maskedCard({
          recipient_name: MASKED_NAME,
          sender_name: 'Demo Fabrics *******456',
          destination: { address: MASKED_ADDRESS, landmark: MASKED_LANDMARK },
          refined_location_note: MASKED_NOTE,
        }),
      }),
    );
    expect(twice?.card).toEqual(once?.card);
  });

  // Break caught (B9-07): the authorised record masked like a list, so that the number a person typed into the address is lost to the officer who has to dial it, or the number to dial itself is starred.
  it('is not masked on the authorised record of one parcel’s call, which is where a number is dialled from', () => {
    const view = parseRecord(
      record({
        card: fullCard({
          recipient_name: NAME,
          destination: { address: ADDRESS, landmark: LANDMARK },
          refined_location_note: NOTE,
        }),
        refined_location_note: NOTE,
        confirmation_attempts: [attempt({ note: NOTE })],
      }),
    );
    expect(view?.card.recipient_phone).toBe('+233240123567');
    expect(view?.card.recipient_name).toBe(NAME);
    expect(view?.card.destination).toEqual({ address: ADDRESS, landmark: LANDMARK });
    expect(view?.card.refined_location_note).toBe(NOTE);
    expect(view?.refined_location_note).toBe(NOTE);
    expect(view?.confirmation_attempts[0]?.note).toBe(NOTE);
  });

  // Break caught (B9-07): the held and the escalated lists keeping the number a person typed into the name or into the note of a follow-up.
  it('is masked in a held or an escalated parcel’s name, reason, follow-up note and step', () => {
    const held = parseHeldParcel(
      heldParcel({
        recipient_name: NAME,
        category: 'ESCALATED',
        last_reason: 'Rang 0244123456 twice',
        next_step: 'Call 0201234567',
        follow_up: { purpose: 'FOLLOW_UP', follow_up_date: '2026-12-22', note: NOTE },
        instruction: {
          source: 'WHATSAPP',
          type: 'Number 0244123456',
          recorded_at: '2026-12-18T09:00:00.000Z',
        },
      }),
    );
    expect(held?.recipient_name).toBe(MASKED_NAME);
    expect(held?.last_reason).toBe('Rang *******456 twice');
    expect(held?.next_step).toBe('Call *******567');
    expect(held?.follow_up?.note).toBe(MASKED_NOTE);
    expect(held?.instruction?.type).toBe('Number *******456');
    const page = parseHeldPage({
      items: [heldParcel({ recipient_name: NAME })],
      next_page_token: null,
    });
    expect(page?.items[0]?.recipient_name).toBe(MASKED_NAME);
    expect(parseHeldParcel(heldParcel())?.recipient_name).toBe('Ama Mensah');
  });

  // Break caught (B9-07): a result of the search drawn with the number typed into its title.
  it('is masked in the title and the hub of a result of the search', () => {
    const found = parseRecipientSearch({
      items: [
        {
          kind: 'RECIPIENT_CONFIRMATION',
          id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
          code: 'ACC-OR-7KQ2MZ',
          title: NAME,
          phone_hint: '+233 ***** 567',
          hub: { id: '5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d', display_name: 'Accra 0244123456' },
        },
      ],
    });
    expect(found?.results[0]?.title).toBe(MASKED_NAME);
    expect(found?.results[0]?.hub?.display_name).toBe('Accra *******456');
    expect(found?.results[0]?.code).toBe('ACC-OR-7KQ2MZ');
    expect(found?.results[0]?.phone_hint).toBe('+233 ***** 567');
  });

  /** The card of the fixture as it parses with nothing typed into it: what a list must leave as it is. */
  function parseMaskedCardOfFixture() {
    const card = maskedCard();
    return {
      order_id: card.order_id,
      order_code: card.order_code,
      sender_name: card.sender_name,
      recipient_name: card.recipient_name,
      recipient_phone_hint: card.recipient_phone_hint,
      destination: card.destination,
      refined_location_note: card.refined_location_note,
      zone_name: card.zone_name,
      committed_date: card.committed_date,
      payer: card.payer,
      amount_due_minor: card.amount_due_minor,
      payment_state: card.payment_state,
    };
  }
});

describe('the held parcels', () => {
  // Break caught (Batch 13, A2): a parcel read without the server's decision on its extension, or with one that contradicts itself, drawn as if it could be granted.
  it('refuses a parcel with no decision on its extension, or a decision that contradicts itself', () => {
    const without = Object.fromEntries(
      Object.entries(heldParcel()).filter(([key]) => key !== 'extension_offer'),
    );
    expect(parseHeldParcel(without)).toBeUndefined();
    expect(
      parseHeldParcel(heldParcel({ extension_offer: extensionOffer({ can_grant: false }) })),
    ).toBeUndefined();
    expect(
      parseHeldParcel(
        heldParcel({ extension_offer: extensionOffer({ blocked_by: 'extension_used' }) }),
      ),
    ).toBeUndefined();
    expect(
      parseHeldParcel(
        heldParcel({
          extension_offer: extensionOffer({ can_grant: false, blocked_by: 'a_rule_from_later' }),
        }),
      ),
    ).toBeUndefined();
    expect(
      parseHeldParcel(heldParcel({ extension_offer: extensionOffer({ can_grant: 'yes' }) })),
    ).toBeUndefined();
    expect(
      parseHeldParcel(
        heldParcel({ extension_offer: extensionOffer({ review_on_if_granted: 'soon' }) }),
      ),
    ).toBeUndefined();
  });

  // Break caught (Batch 13, A2): the offer worked out from the dates, or read as present where the server said nothing could be granted.
  it('reads the decision as the server gave it, and never works one out from the dates', () => {
    const offered = parseHeldParcel(heldParcel());
    expect(offered?.extension_offer).toEqual({
      can_grant: true,
      blocked_by: null,
      review_on_if_granted: '2027-01-05',
      delivery_window_ends_on: '2026-12-31',
      delivery_date_limit_if_granted: '2027-01-02',
    });
    // A date limit on the parcel is not an offer, and no date limit is not a refusal.
    const used = parseHeldParcel(
      heldParcel({
        extension_date_limit: '2027-01-02',
        extension_expires_on: null,
        extension_offer: extensionOffer({
          can_grant: false,
          blocked_by: 'extension_used',
          review_on_if_granted: null,
          delivery_window_ends_on: null,
          delivery_date_limit_if_granted: null,
        }),
      }),
    );
    expect(used?.extension_date_limit).toBe('2027-01-02');
    expect(used?.extension_offer.can_grant).toBe(false);
  });

  it('reads the review reason and the issue, and refuses a reason that is not one', () => {
    const held = parseHeldParcel(
      heldParcel({
        category: 'ESCALATED',
        issue: 'FEE_DISPUTED',
        senior_review: {
          reason_code: 'HOLD_REVIEW_14_DAYS',
          opened_at: '2026-12-18T09:00:00.000Z',
        },
      }),
    );
    expect(held?.senior_review?.reason_code).toBe('HOLD_REVIEW_14_DAYS');
    expect(held?.issue).toBe('FEE_DISPUTED');
    expect(
      parseHeldParcel(
        heldParcel({
          senior_review: {
            reason_code: 'NOT_REACHED_FOR_14_DAYS',
            opened_at: '2026-12-18T09:00:00.000Z',
          },
        }),
      ),
    ).toBeUndefined();
    expect(parseHeldPage({ items: [heldParcel()], next_page_token: 'next' })?.next_page_token).toBe(
      'next',
    );
  });
});

describe('the search and the other reads', () => {
  it('keeps the calls before departure alone and says when more share the number than it lists', () => {
    const found = parseRecipientSearch({
      recipient_calls_truncated: true,
      items: [
        {
          kind: 'RECIPIENT_CONFIRMATION',
          id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
          title: 'Ama Mensah',
          phone_hint: '+233 ***** 567',
        },
        { kind: 'RIDER', id: '2b3c4d5e-6f70-4b8c-9d0e-1f2a3b4c5d6e', title: 'A rider' },
        { kind: 'PICKUP_REQUEST', id: '3c4d5e6f-7081-4c9d-8e1f-2a3b4c5d6e7f', title: 'A request' },
      ],
    });
    expect(found?.results.map((each) => each.title)).toEqual(['Ama Mensah']);
    expect(found?.truncated).toBe(true);
    expect(
      parseRecipientSearch({
        items: [
          {
            kind: 'RECIPIENT_CONFIRMATION',
            id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
            title: 'x',
            phone_hint: '+233240123567',
          },
        ],
      }),
    ).toBeUndefined();
  });

  it('reads the notices of the sender channel by channel, and the next step the officer takes', () => {
    const view = parseContactException(
      exception({
        notices: [
          {
            id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
            kind: 'REFUSAL_NOTICE',
            channels: ['SMS'],
            service_date: null,
            decided_at: '2026-12-19T08:00:00.000Z',
            current: true,
            deliveries: [{ channel: 'SMS', outcome: 'FAILED', suppression_reason: null }],
            portal_access: 'NO_ACCOUNT',
            next_action: 'CONTACT_SENDER',
            entry: { title: 'Notice', text: 'Text' },
          },
        ],
      }),
    );
    expect(view?.notices[0]?.next_action).toBe('CONTACT_SENDER');
    expect(view?.notices[0]?.deliveries[0]?.outcome).toBe('FAILED');
    expect(parseContactException(exception({ notices: [{ id: 'x' }] }))).toBeUndefined();
  });

  it('reads the day’s runs for the filter, and refuses a run with no code', () => {
    expect(
      parseRunOptions({
        items: [
          {
            id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
            code: 'ACC-DR-4HM7QP',
            state: 'DRAFT',
            assigned_rider_id: null,
          },
        ],
      }),
    ).toEqual([
      {
        id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
        code: 'ACC-DR-4HM7QP',
        state: 'DRAFT',
        assigned: false,
      },
    ]);
    expect(
      parseRunOptions({ items: [{ id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', state: 'DRAFT' }] }),
    ).toBeUndefined();
  });
});

/**
 * **The hold that names nothing** (`held_for_arrangement`, contract 5.191.0; SLICE-002, Batch 12, finding A of the independent review of Batch 11). The record says it to staff and only when so (`true`); it
 * is absent otherwise, and for a rider. The judge only reads it and decides nothing: **missing is false**, and a value that is not a boolean is not the API's, so the record is refused whole.
 */
describe('the field that says a hold names nothing', () => {
  it('is true when the record says so, and false when it says nothing', () => {
    expect(parseRecord(record({ held_for_arrangement: true }))?.held_for_arrangement).toBe(true);
    expect(parseRecord(record())?.held_for_arrangement).toBe(false);
    expect(parseRecord(record({ held_for_arrangement: false }))?.held_for_arrangement).toBe(false);
  });

  // Break caught: a value that is not a boolean read as true or as nothing, so that a form is opened (or kept shut) on an answer that is not the API's.
  it.each([['true'], [1], [null], ['yes'], [{}]])(
    'refuses a record whose field is %j, whole',
    (value) => {
      expect(parseRecord(record({ held_for_arrangement: value }))).toBeUndefined();
    },
  );

  it('is carried by the fixture of a hold that names nothing, and by none that waits for Ops', () => {
    const naming = parseRecord(recordHeldForArrangement());
    expect(naming?.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(naming?.held_for_arrangement).toBe(true);
    expect(naming?.confirmation_attempts.every((call) => reachedWithNoArrangement(call))).toBe(
      true,
    );
    const waiting = parseRecord(recordHeldForOps());
    expect(waiting?.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(waiting?.held_for_arrangement).toBe(false);
  });

  // Break caught: the field read from a list item, which does not carry it, or taken as a state of its own.
  it('is a fact of the record and of nothing else: a list item has none, and the state is untouched', () => {
    const item = parseConfirmationItem(queueItem({ held_for_arrangement: true }));
    expect(item).toBeDefined();
    expect(item).not.toHaveProperty('held_for_arrangement');
    expect(parseRecord(record({ state: 'CONFIRMED', held_for_arrangement: true }))?.state).toBe(
      'CONFIRMED',
    );
  });
});

/**
 * The change that waits for the recipient's agreement on a held parcel (contract 5.203.0, Batch 14's repairs, C2). **The real record** is `record-agreement-follow-up`, captured from the API by
 * `agreement-follow-up.db.test.ts`; each other body is that record with only its follow-up changed, and says so (SYNTHETIC variations of one member). An answer that tells it inconsistently is refused whole.
 */
describe('the follow-up of a change that waits for the recipient’s agreement', () => {
  const real = (): Record<string, unknown> =>
    JSON.parse(
      readFileSync(
        resolve(
          import.meta.dirname,
          '../../../test/fixtures/confirmation/record-agreement-follow-up.json',
        ),
        'utf8',
      ),
    ) as Record<string, unknown>;
  const withFollowUp = (more: unknown): Record<string, unknown> => ({
    ...real(),
    agreement_follow_up: more,
  });
  const told = (): Record<string, unknown> =>
    structuredClone(real().agreement_follow_up as Record<string, unknown>);

  it('is read from the real record: the change, the place, the amount in pesewas and the day', () => {
    const view = parseRecord(real());
    expect(view?.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(view?.agreement_follow_up).toMatchObject({
      place: { address: 'Kasoa Junction, filling station' },
      amount_due_minor: 8000,
      moves_day: false,
    });
    expect(view?.agreement_follow_up?.terms_change_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('is none where the record tells none, and where the member is null', () => {
    expect(parseRecord(record())?.agreement_follow_up).toBeNull();
    expect(parseRecord(withFollowUp(null))?.agreement_follow_up).toBeNull();
  });

  it.each([
    [
      'an amount that is not whole',
      { ...told(), amount_due: { amount_minor: 80.5, currency: 'GHS' } },
    ],
    ['a negative amount', { ...told(), amount_due: { amount_minor: -1, currency: 'GHS' } }],
    ['another currency', { ...told(), amount_due: { amount_minor: 8000, currency: 'USD' } }],
    ['no amount', { ...told(), amount_due: undefined }],
    ['no place', { ...told(), place: undefined }],
    ['an empty place', { ...told(), place: { address: '' } }],
    ['a day that is not a day', { ...told(), service_date: 'soon' }],
    ['a change that is not an identifier', { ...told(), terms_change_id: 'the change' }],
    ['a day flag that is not a boolean', { ...told(), moves_day: 'yes' }],
    ['a member that is not an object', 'follow up'],
  ])('refuses the whole record that tells %s', (_name, member) => {
    expect(parseRecord(withFollowUp(member))).toBeUndefined();
  });
});

/**
 * **Who answered a call that agreed nothing** (contract 5.210.0; the independent review of PR #158, finding 3). **The real record** is `record-call-answered-by`, captured from the API by `call-answered-by.db.test.ts`: a
 * receiver the recipient named answered a call recorded as *No arrangement agreed*. It is history for staff and never an agreement: a body that records it beside an agreement, for another answer or beside a day is not the
 * API's and is refused whole, and a call that recorded nobody says nothing and is never the recipient's.
 */
describe('who answered a call that agreed nothing', () => {
  const real = (): Record<string, unknown> =>
    JSON.parse(
      readFileSync(
        resolve(
          import.meta.dirname,
          '../../../test/fixtures/confirmation/record-call-answered-by.json',
        ),
        'utf8',
      ),
    ) as Record<string, unknown>;
  const withCall = (more: Record<string, unknown>): Record<string, unknown> => {
    const body = real();
    const [first] = body.confirmation_attempts as Record<string, unknown>[];
    return { ...body, confirmation_attempts: [{ ...first, ...more }] };
  };

  it('is read from the real record: a receiver, by its contact, and no agreement', () => {
    const [call] = parseRecord(real())?.confirmation_attempts ?? [];
    expect(call).toMatchObject({ outcome: 'reschedule', requested_date: null, agreed_by: null });
    expect(call?.answered_by_contact_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('is nobody where the call recorded nobody', () => {
    const body = real();
    const [first] = body.confirmation_attempts as Record<string, unknown>[];
    const without = Object.fromEntries(
      Object.entries(first ?? {}).filter(([name]) => name !== 'answered_by'),
    );
    const [call] =
      parseRecord({ ...body, confirmation_attempts: [without] })?.confirmation_attempts ?? [];
    expect(call?.answered_by_contact_id).toBeNull();
  });

  // Break caught: a body that records an agreement and who answered together taken as the API's, or who answered recorded for a call that asked for a day or carried another answer.
  it.each([
    ['an agreement beside it', { agreed_by: 'RECIPIENT' }],
    ['a day beside it', { requested_date: '2026-12-28' }],
    ['another answer', { outcome: 'confirmed' }],
    ['no contact', { answered_by: {} }],
    ['a contact that is not an identifier', { answered_by: { receiver_contact_id: 'Kofi' } }],
    ['something that is not an object', { answered_by: 'Kofi' }],
  ])('refuses the whole record that tells who answered with %s', (_name, member) => {
    expect(parseRecord(withCall(member))).toBeUndefined();
  });
});

/**
 * **Who agreed on a call** (contract 5.204.0, Batch 14's repairs, D2). **The real record** is `record-receiver-day`, captured from the API by `receiver-redirect.db.test.ts`: a day a receiver asked for, kept as the
 * receiver's and held for Ops. Each other body is that record with only the speaker changed, and says so (SYNTHETIC variations of one member). **No speaker is no speaker**: a call that recorded nobody is never read as the
 * recipient's, and a body that names a receiver with no contact, or a contact with no receiver, is refused whole.
 */
describe('who agreed on a call', () => {
  const real = (): Record<string, unknown> =>
    JSON.parse(
      readFileSync(
        resolve(
          import.meta.dirname,
          '../../../test/fixtures/confirmation/record-receiver-day.json',
        ),
        'utf8',
      ),
    ) as Record<string, unknown>;
  const withCall = (more: Record<string, unknown>): Record<string, unknown> => {
    const body = real();
    const [first] = body.confirmation_attempts as Record<string, unknown>[];
    return { ...body, confirmation_attempts: [{ ...first, ...more }] };
  };

  it('is read from the real record: a receiver, by its contact, beside the day it asked for', () => {
    // The day is the one the capture holds (a capture is made on the day it is made and asks a day in relation to it): the record keeps it as it was told, and a capture made again does not break this.
    const [asked] = real().confirmation_attempts as { requested_date?: string }[];
    expect(asked?.requested_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const [call] = parseRecord(real())?.confirmation_attempts ?? [];
    expect(call).toMatchObject({
      outcome: 'reschedule',
      requested_date: asked?.requested_date,
      agreed_by: 'DESIGNATED_RECEIVER',
    });
    expect(call?.receiver_contact_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('is nobody where the call recorded nobody, and never the recipient', () => {
    const body = withCall({ agreed_by: undefined, receiver_contact_id: undefined });
    const [call] = parseRecord(body)?.confirmation_attempts ?? [];
    expect(call).toMatchObject({ agreed_by: null, receiver_contact_id: null });
    expect(parseRecord(withCall({ agreed_by: null, receiver_contact_id: null }))).toBeDefined();
  });

  it('reads the recipient as the one who agreed, with no receiver', () => {
    const body = withCall({ agreed_by: 'RECIPIENT', receiver_contact_id: undefined });
    const [call] = parseRecord(body)?.confirmation_attempts ?? [];
    expect(call).toMatchObject({ agreed_by: 'RECIPIENT', receiver_contact_id: null });
  });

  it.each([
    ['a receiver with no contact', { receiver_contact_id: undefined }],
    ['the recipient with a receiver’s contact', { agreed_by: 'RECIPIENT' }],
    ['nobody with a contact', { agreed_by: undefined }],
    ['a speaker the contract does not have', { agreed_by: 'THE_SENDER' }],
    ['a contact that is not an identifier', { receiver_contact_id: 'Kofi' }],
    ['a speaker that is not text', { agreed_by: 7 }],
  ])('refuses the whole record that tells %s', (_name, change) => {
    expect(parseRecord(withCall(change))).toBeUndefined();
  });
});
