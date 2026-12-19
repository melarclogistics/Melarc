import { describe, expect, it } from 'vitest';

import {
  attempt,
  exception,
  heldParcel,
  maskedCard,
  queueItem,
  record,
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
      expect(parseMorningNotice({ service_date: '2026-12-19', state })?.state).toBe(state);
    }
    expect(parseMorningNotice({ state: 'SENT' })).toBeUndefined();
    expect(parseMorningNotice(null)).toBeNull();
  });
});

describe('the held parcels', () => {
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
