import { describe, expect, it } from 'vitest';

import { termsNoticesOf, type NoticeRow } from './order-change-notices.js';
import { repriceReachOf } from './order-terms-changes.service.js';

const HUB_A = '11111111-1111-4111-8111-111111111111';
const HUB_B = '22222222-2222-4222-8222-222222222222';

/**
 * The hubs a session's keys of repricing reach (the review of 27 November 2026, finding 5): the list and the detail open under `pricing.correction.create`, whose reach may be wider than the key of repricing,
 * so a repricing is shown only where the session's own key of repricing reaches. Each break named below is one these tests catch.
 */
describe('the hubs the keys of repricing reach', () => {
  // Break caught: the reach of the key that opens the list used for the repricings in it (a broad correction grant lending a narrow repricing grant its hubs).
  it('is the hubs of the repricing grants only, whatever the grant that opens the list reaches', () => {
    expect(repriceReachOf([{ hubScopeMode: 'SET', authorizedHubIds: [HUB_A] }])).toEqual({
      all: false,
      hubs: [HUB_A],
    });
  });

  // Break caught: a session with no key of repricing shown any repricing.
  it('reaches nothing for a session that holds no key of repricing', () => {
    expect(repriceReachOf([])).toEqual({ all: false, hubs: [] });
    expect(repriceReachOf([{ hubScopeMode: 'SET', authorizedHubIds: [] }])).toEqual({
      all: false,
      hubs: [],
    });
  });

  // Break caught: one key's hubs lost when two keys of repricing are held, or an all-hub grant read as a list of hubs.
  it('adds the hubs of the two keys, and an all-hub grant reaches every hub', () => {
    expect(
      repriceReachOf([
        { hubScopeMode: 'SET', authorizedHubIds: [HUB_A.toUpperCase()] },
        { hubScopeMode: 'SET', authorizedHubIds: [HUB_B, HUB_A] },
      ]),
    ).toEqual({ all: false, hubs: [HUB_A, HUB_B] });
    expect(
      repriceReachOf([
        { hubScopeMode: 'ALL', authorizedHubIds: [] },
        { hubScopeMode: 'SET', authorizedHubIds: [HUB_B] },
      ]),
    ).toEqual({ all: true, hubs: [HUB_B] });
  });
});

/**
 * What the correction says of each notice (Run K, the Product Owner's go-ahead of 28 November 2026): who was to be told, over what, and what became of it, from the rows the database reports. Each break named is one
 * these tests catch.
 */
describe('what became of the notices of a change', () => {
  const CHANGE = '33333333-3333-4333-8333-333333333333';
  const row = (over: Partial<NoticeRow>): NoticeRow => ({
    change_id: CHANGE,
    event_type: 'order.terms.recipient_repriced',
    relay_state: 'RELAYED',
    audience: 'RECIPIENT',
    state: 'QUEUED',
    suppression_reason: null,
    ...over,
  });
  const only = (rows: NoticeRow[]) => termsNoticesOf(rows).get(CHANGE);

  // Break caught: a message that waits, one that is on its way and one that was delivered told as the same thing, or a held one told as sent.
  it('tells waiting, sent, delivered, held and failed apart, with the reason only for a held one', () => {
    expect(
      ['QUEUED', 'LEASED', 'RETRYABLE', 'SENT', 'DELIVERED', 'SUPPRESSED', 'FAILED', 'EXPIRED'].map(
        (state) => only([row({ state, suppression_reason: 'WORDING_NOT_APPROVED' })])?.[0],
      ),
    ).toEqual([
      { audience: 'RECIPIENT', channel: 'SMS', outcome: 'WAITING', held_reason: null },
      { audience: 'RECIPIENT', channel: 'SMS', outcome: 'WAITING', held_reason: null },
      { audience: 'RECIPIENT', channel: 'SMS', outcome: 'WAITING', held_reason: null },
      { audience: 'RECIPIENT', channel: 'SMS', outcome: 'SENT', held_reason: null },
      { audience: 'RECIPIENT', channel: 'SMS', outcome: 'DELIVERED', held_reason: null },
      {
        audience: 'RECIPIENT',
        channel: 'SMS',
        outcome: 'HELD',
        held_reason: 'WORDING_NOT_APPROVED',
      },
      { audience: 'RECIPIENT', channel: 'SMS', outcome: 'FAILED', held_reason: null },
      { audience: 'RECIPIENT', channel: 'SMS', outcome: 'FAILED', held_reason: null },
    ]);
  });

  // Break caught: a state this code does not know shown as sent, which would tell a person a notice went when nothing says so.
  it('shows a state it does not know as failed and never as sent', () => {
    expect(only([row({ state: 'SOMETHING_NEW' })])?.[0]?.outcome).toBe('FAILED');
  });

  // Break caught: the registered vendor's feed entry told as a text, or the walk-in sender told as the recipient.
  it('says the sender is told over its own channel and the recipient over a text', () => {
    expect(
      only([
        row({ event_type: 'order.terms.repriced', audience: 'VENDOR_FEED', state: 'DELIVERED' }),
        row({ event_type: 'order.terms.repriced', audience: 'AD_HOC_SENDER', state: 'SENT' }),
      ]),
    ).toEqual([
      { audience: 'SENDER', channel: 'FEED', outcome: 'DELIVERED', held_reason: null },
      { audience: 'SENDER', channel: 'SMS', outcome: 'SENT', held_reason: null },
    ]);
  });

  // Break caught: an envelope the lane has not turned into messages yet told as nothing (the correction would say nobody is to be told), or a dead-lettered one told as waiting forever.
  it('says an envelope not yet relayed is waiting, a dead one failed, and one relayed with nobody to tell says nothing', () => {
    const empty = { audience: null, state: null, suppression_reason: null };
    expect(only([row({ ...empty, relay_state: 'PENDING' })])).toEqual([
      { audience: 'RECIPIENT', channel: null, outcome: 'WAITING', held_reason: null },
    ]);
    expect(
      only([row({ ...empty, relay_state: 'LEASED', event_type: 'order.terms.repriced' })]),
    ).toEqual([{ audience: 'SENDER', channel: null, outcome: 'WAITING', held_reason: null }]);
    expect(only([row({ ...empty, relay_state: 'DEAD' })])?.[0]?.outcome).toBe('FAILED');
    // The recipient of a payer correction is the recipient, as the recipient of a repricing is.
    expect(
      only([
        row({ ...empty, relay_state: 'PENDING', event_type: 'order.payer.recipient_changed' }),
      ]),
    ).toEqual([{ audience: 'RECIPIENT', channel: null, outcome: 'WAITING', held_reason: null }]);
    expect(only([row({ ...empty, relay_state: 'RELAYED' })])).toBeUndefined();
  });
});
