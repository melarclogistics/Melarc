import type { RiderReadinessView, RunView } from './run-shape';

/**
 * **May this run be released for calls now, and is a release on its way** (SLICE-002, Batch 12, finding F): the one answer that the control at the head of the run's page and the control beside the blocker
 * *The run has not been released for calls* are both drawn from. At the first contact with the real API (20 December 2026) the two were drawn by two rules: with the rider not ready, the one at the head of
 * the page was disabled and the one beside the blocker was enabled, and the API refused it (`not_service_day`).
 *
 * **What it is made from**: the run's own facts (its state, its day, whether it has a rider and whether it was released), the day it is in Accra, the rider's readiness **as the server gave it** (never
 * worked out here, and a rider the read did not list is left to the server to judge), and whether the act is being sent. **What it is not**: a decision. It says what the page draws; the server judges every
 * release under its locks, and what it knows and the page cannot (the end of the hub's own day, a parcel that is no longer eligible) is told as a refusal, in its own words, as it always was. Whether the
 * session may release at all is the session's key, which the page asks once where it builds the act: a person who holds none is offered neither control.
 */

/** Why a release that is drawn cannot be pressed: the run is for a day that is not today (to come, or passed), or the server's verdict is that the rider is not ready. */
export type ReleaseHold = 'day_to_come' | 'day_passed' | 'rider_not_ready';

export type ReleaseOffer =
  /** Nothing to release: the run was released, has no rider (the rider comes first) or is no longer a draft. No control is drawn. */
  | { readonly kind: 'none' }
  /** The release can be pressed. */
  | { readonly kind: 'open' }
  /** The release is drawn and cannot be pressed, and says why. */
  | { readonly kind: 'held'; readonly hold: ReleaseHold }
  /** The act is being sent: the control says so and ignores a press. */
  | { readonly kind: 'sending' };

export interface ReleaseFacts {
  readonly run: Pick<
    RunView,
    'state' | 'service_date' | 'assigned_rider_id' | 'released_for_confirmation_at'
  >;
  /** Today in Accra (`YYYY-MM-DD`, from `todayText`): the day a run is released on. */
  readonly today: string;
  /** The rider's readiness for the run's day as the server gave it, or nothing where the read has not said (not read yet, or the rider is not listed). */
  readonly verdict: Pick<RiderReadinessView, 'ready'> | undefined;
  /** The release is being sent now. */
  readonly sending: boolean;
}

export function releaseOfferOf(facts: ReleaseFacts): ReleaseOffer {
  const { run } = facts;
  // Nothing to offer: it is no longer a draft, it was released (the release is written once), or it has no rider yet (the API refuses `no_rider`: the rider comes first).
  if (run.state !== 'DRAFT' || run.released_for_confirmation_at !== null) return { kind: 'none' };
  if (run.assigned_rider_id === null) return { kind: 'none' };
  if (facts.sending) return { kind: 'sending' };
  // **The day first**: a run is released on its own day (`not_service_day`), and a rider's readiness for another day says nothing the officer can mend (a check-in is for today only).
  if (run.service_date !== facts.today) {
    return { kind: 'held', hold: run.service_date > facts.today ? 'day_to_come' : 'day_passed' };
  }
  if (facts.verdict !== undefined && !facts.verdict.ready) {
    return { kind: 'held', hold: 'rider_not_ready' };
  }
  return { kind: 'open' };
}
