import { describe, expect, it } from 'vitest';

import { releaseOfferOf, type ReleaseFacts } from './run-release';

/**
 * The one answer to *may this run be released for calls now, and is a release on its way* (SLICE-002, Batch 12, finding F), from what the read of the run carries, the day it is in Accra and the
 * rider's readiness as the server gave it. It is a hint of the page and decides nothing: the server judges every release, under its locks, and a refusal is told as it always was.
 */
const TODAY = '2026-12-19';
const eligible: ReleaseFacts = {
  run: {
    state: 'DRAFT',
    service_date: TODAY,
    assigned_rider_id: '00000000-0000-4000-8000-000000000020',
    released_for_confirmation_at: null,
  },
  today: TODAY,
  verdict: { ready: true },
  sending: false,
};
const facts = (change: {
  readonly run?: Partial<ReleaseFacts['run']>;
  readonly today?: string;
  readonly verdict?: ReleaseFacts['verdict'];
  readonly sending?: boolean;
}): ReleaseFacts => ({
  ...eligible,
  ...(change.today === undefined ? {} : { today: change.today }),
  ...('verdict' in change ? { verdict: change.verdict } : {}),
  ...(change.sending === undefined ? {} : { sending: change.sending }),
  run: { ...eligible.run, ...change.run },
});

describe('may this run be released for calls now', () => {
  // Break caught: a draft of today with a ready rider that is not offered.
  it('is open for a draft of today, with a rider, not yet released, whose rider is ready', () => {
    expect(releaseOfferOf(eligible)).toEqual({ kind: 'open' });
  });

  // Break caught: a release held back for a rider the readiness read did not list or has not answered: the server's own verdict is the page's only evidence of readiness, and what it has not given is not "not ready".
  it('is open while the readiness has not been read, and the server judges', () => {
    expect(releaseOfferOf(facts({ verdict: undefined }))).toEqual({ kind: 'open' });
  });

  // Break caught (the first contact with the real API, 20 December 2026): a release offered for a rider who is not ready, which the API refuses.
  it('is held when the server’s verdict is that the rider is not ready', () => {
    expect(releaseOfferOf(facts({ verdict: { ready: false } }))).toEqual({
      kind: 'held',
      hold: 'rider_not_ready',
    });
  });

  // Break caught: a release offered for a run of another day, which the API refuses (`not_service_day`); the day to come and the day that has passed are told apart.
  it('is held for a run of another day, told as a day to come or a day that has passed', () => {
    expect(releaseOfferOf(facts({ today: '2026-12-18' }))).toEqual({
      kind: 'held',
      hold: 'day_to_come',
    });
    expect(releaseOfferOf(facts({ today: '2026-12-20' }))).toEqual({
      kind: 'held',
      hold: 'day_passed',
    });
  });

  // Break caught: the rider's readiness told for a day on which nothing can be mended (a check-in is for today only), so that the officer is told to fix what cannot be fixed.
  it('says the day first when both the day and the rider’s readiness are against it', () => {
    expect(releaseOfferOf(facts({ today: '2026-12-18', verdict: { ready: false } }))).toEqual({
      kind: 'held',
      hold: 'day_to_come',
    });
  });

  // Break caught: a release offered for a run that has been released already, so that the second press asks the API to release it again.
  it('is not offered for a run that has been released, whatever else is true of it', () => {
    const released = { released_for_confirmation_at: '2026-12-19T07:00:00.000Z' };
    expect(releaseOfferOf(facts({ run: released }))).toEqual({ kind: 'none' });
    expect(releaseOfferOf(facts({ run: released, today: '2026-12-20' }))).toEqual({ kind: 'none' });
    expect(releaseOfferOf(facts({ run: released, verdict: { ready: false } }))).toEqual({
      kind: 'none',
    });
    expect(releaseOfferOf(facts({ run: released, sending: true }))).toEqual({ kind: 'none' });
  });

  // Break caught: a release offered for a run that has no rider (the API refuses `no_rider`): the rider comes first.
  it('is not offered for a run that has no rider', () => {
    expect(releaseOfferOf(facts({ run: { assigned_rider_id: null } }))).toEqual({ kind: 'none' });
  });

  // Break caught: a release offered for a run that is no longer a draft.
  it.each(['DISPATCHED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const)(
    'is not offered for a run that is %s',
    (state) => {
      expect(releaseOfferOf(facts({ run: { state } }))).toEqual({ kind: 'none' });
    },
  );

  // Break caught: a release that is on its way drawn as one that can be pressed again, or as one that is held.
  it('is on its way while the act is being sent, before it is judged for the day or the rider', () => {
    expect(releaseOfferOf(facts({ sending: true }))).toEqual({ kind: 'sending' });
    expect(releaseOfferOf(facts({ sending: true, today: '2026-12-20' }))).toEqual({
      kind: 'sending',
    });
    expect(releaseOfferOf(facts({ sending: true, verdict: { ready: false } }))).toEqual({
      kind: 'sending',
    });
  });
});
