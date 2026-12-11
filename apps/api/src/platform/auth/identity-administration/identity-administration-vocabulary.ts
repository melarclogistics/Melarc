/**
 * The closed sets of the failure modes of identity administration (SLICE-009, S9.33; OBSERVABILITY_AND_RECOVERY.md section 3, the *Identity administration* row, and section 4.3f): the acts that decide who may work
 * (a rider's onboarding and standing, a staff member's standing and a staff member's bundle change) and the sign-ins their decisions refuse. **A label of a metric is never an identifier, a name, a note or a reason**, so each
 * set is closed here and the catalogue (`platform/metrics/metric-catalogue.ts`) states it from these constants, as it does for the vendor's (`vendor-vocabulary.ts`). The helpers that count with them are
 * `identity-administration-metrics.ts`.
 */

/**
 * The acts that decide on a record the officer read first, each of which can be refused because the record is no longer as it was read (`identity_decision_conflicts_total{act}`): the decision on a rider's application,
 * the four acts of a rider's standing, the three acts of a staff member's standing, and the proposal and the decision of a staff member's bundle change. A closed set: the label of a metric is never an identifier.
 */
export const IDENTITY_DECISION_ACTS = [
  'RIDER_DECISION',
  'RIDER_AVAILABILITY',
  'RIDER_SUSPENSION',
  'RIDER_REACTIVATION',
  'RIDER_OFFBOARDING',
  'STAFF_SUSPENSION',
  'STAFF_REACTIVATION',
  'STAFF_OFFBOARDING',
  'BUNDLE_PROPOSAL',
  'BUNDLE_DECISION',
] as const;
export type IdentityDecisionAct = (typeof IDENTITY_DECISION_ACTS)[number];

/**
 * The acts that exist to **end someone's access** (`identity_access_removals_failed_total{act}`): a rider made unavailable, suspended or offboarded, a staff member suspended or offboarded, and the approval of a bundle change
 * (which ends every session of the person, `AUTHORITY_CHANGED`). A reactivation, a proposal and a rejection end nothing, and so are not here; the availability act is counted only for a status other than `ACTIVE`, and the
 * decision on a bundle change only when it approves.
 */
export const IDENTITY_ACCESS_REMOVAL_ACTS = [
  'RIDER_AVAILABILITY',
  'RIDER_SUSPENSION',
  'RIDER_OFFBOARDING',
  'STAFF_SUSPENSION',
  'STAFF_OFFBOARDING',
  'BUNDLE_DECISION',
] as const;
export type IdentityAccessRemovalAct = (typeof IDENTITY_ACCESS_REMOVAL_ACTS)[number];

/**
 * What is known of an act that exists to end someone's access when it **failed operationally** (`identity_access_removals_failed_total{outcome}`; the review of 6 December 2026, finding 7). `ROLLED_BACK`: the work or the server
 * refused it and nothing was kept, so the person keeps the access the act was to end until it is made again and succeeds. `UNKNOWN`: the commit was in flight when the connection ended or the budget ran out
 * (`CommitOutcomeUnknownError`), **so the act may have committed**: the person may already have lost the access, and the person's standing and sessions are read before the act is repeated. A closed set, and no identifier.
 */
export const IDENTITY_ACCESS_REMOVAL_OUTCOMES = ['ROLLED_BACK', 'UNKNOWN'] as const;
export type IdentityAccessRemovalOutcome = (typeof IDENTITY_ACCESS_REMOVAL_OUTCOMES)[number];

/**
 * The rules a refused retirement of a bootstrap administrator names (MIGRATION_AND_SEEDING.md section 3.4; `staff_offboarding_refused_total{rule}`): the first of the five conditions of a successor that fewer than two
 * candidates meet, and `OTHER` for any refusal given without one of them.
 */
export const SUCCESSOR_REFUSAL_RULES = [
  'bootstrap_successor_not_approved',
  'bootstrap_successor_no_credential',
  'bootstrap_successor_no_active_factor',
  'bootstrap_successor_not_ready',
  'bootstrap_successor_no_sign_in',
  'OTHER',
] as const;
export type SuccessorRefusalRule = (typeof SUCCESSOR_REFUSAL_RULES)[number];

/**
 * The kinds of principal that hold a session (`identity_sessions_outliving_standing{principal}`; D-09-23): a staff member and a rider, whose status is their standing, and a vendor account, whose status is (`ACTIVE` or
 * `SUSPENDED`: what a vendor's sign-in judges and a suspension sets, and not the organisation's approval). A closed set, and no identifier.
 */
export const SESSION_PRINCIPALS = ['STAFF', 'RIDER', 'VENDOR'] as const;
export type SessionPrincipal = (typeof SESSION_PRINCIPALS)[number];

/** The two kinds of principal whose sign-in judges a standing (`identity_sign_in_refused_for_standing_total{principal}`): the vendor's is another counter's, and its states are not these. */
export const SIGN_IN_PRINCIPALS = ['STAFF', 'RIDER'] as const;
export type SignInPrincipal = (typeof SIGN_IN_PRINCIPALS)[number];

/**
 * The standings that forbid a sign-in (`identity_sign_in_refused_for_standing_total{standing}`): every status of a staff member or of a rider but `ACTIVE`. `INACTIVE` and `TEMPORARILY_UNAVAILABLE` are a rider's alone, and
 * a staff member's are the other four.
 */
export const SIGN_IN_STANDINGS = [
  'PENDING_APPROVAL',
  'REJECTED',
  'INACTIVE',
  'TEMPORARILY_UNAVAILABLE',
  'SUSPENDED',
  'OFFBOARDED',
] as const;
export type SignInStanding = (typeof SIGN_IN_STANDINGS)[number];
