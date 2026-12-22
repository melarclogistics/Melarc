/**
 * The closed list of task capabilities a `SYSTEM` context may work under (data-scope-registry.md §5.2;
 * SECURITY_DESIGN.md §14.1 and §14.1b). A `SYSTEM` context has no person, so what it may touch is decided by one
 * capability, and no policy tests `SYSTEM` alone. The list is the registry's: a capability is added to the registry
 * first, with the identity that holds its grants and the tables it may touch, and here in the same change, and a
 * test reads the registry and fails when the two disagree.
 *
 * Not in the list, and not accepted until they are: the other task classes of an `Outbox` envelope (§14.7). The first, the notification
 * lane, arrived with the `Outbox` table (S1.12a, migration 0055); the others arrive with the jobs that need them. Where the
 * documents name `outbox_task_permits('<table>')`, a policy of this build tests `melarc.task_capability() = '<class>'` with the
 * envelope's own identifiers beside it (`melarc.outbox_aggregate_id()`, `melarc.outbox_hub_id()`), which is the same permit written
 * as the capability the lint already knows.
 */
export const TASK_CAPABILITIES = [
  'authentication',
  'rate_limit',
  'seed',
  'credential_delivery',
  'bootstrap',
  // The change of a bundle or of a fixed policy after the seed (S0.27; migration 0017). Only the database functions
  // `melarc.change_role_bundle` and `melarc.change_fixed_policy` assert it, for their own statements, and only the migration login
  // may execute them: no application context is opened under it.
  'policy_change',
  // The business-rule configuration read for a server-side rule evaluated on behalf of any principal (S1.4; migration 0042): the hub's
  // settings, service zones and aliases, and the COMPANY-scope settings. Read-only. Opened by the configuration reader of
  // `platform/settings` in its own read transaction, so that a vendor's booking can be priced as an estimate without a vendor context
  // ever reading a table the registry denies it.
  'configuration',
  // The notification lane of the delivery worker (S1.12a; migration 0055; registry §5.1 `worker:notification`): it leases the
  // outbox envelopes of business acts, reloads the one aggregate an envelope names under that envelope's scope, and writes and sends
  // the notifications. Held by the worker's login through the grant set `melarc_worker_cap_notification`, so it is a separation and
  // not only a label: the API's login holds none of the grants.
  'notification',
  // The evidence validation lane of the delivery worker (S1.11; migration 0080; registry §5.1 `worker:evidence_validation`): it expires the abandoned captures
  // (`PENDING_UPLOAD` whose upload window has passed) and keeps them, and is the place the malicious-content check will run (OB-S1-05, the owner's). Held by the
  // worker's login through the grant set `melarc_worker_cap_evidence_validation`, so it is a separation and not only a label: the API's login holds none of the grants.
  'evidence_validation',
  // The failure backstop lane of the delivery worker (S1.28; migration 0084; registry §5.1 `worker:pickup_backstop`; D-A1, the Product Owner, 11 November 2026): it escalates a
  // pickup failure that has sat undecided in the Ops decision context beyond its hub's `stale_failure_backstop_hours`, and does nothing else. Held by the worker's login
  // through the grant set `melarc_worker_cap_pickup_backstop`, whose one privilege is the execution of `melarc.failure_backstop_escalate`: a separation and not only a label.
  'pickup_backstop',
  // The day-end lane of the delivery worker (SLICE-002, task C5; migration 0217; registry §5.1 `worker:delivery_day_end`; D-02-38, D-02-42): it cancels the undispatched drafts whose operating day has ended,
  // withdraws their approvals and moves their ordinary parcels to the next eligible service day, and does nothing else. Held by the worker's login through the grant set `melarc_worker_cap_delivery_day_end`,
  // whose one privilege is the execution of `melarc.expire_delivery_drafts`: a separation and not only a label.
  'delivery_day_end',
  // The end-of-transaction check of a collection record (Run B, Part 1, item 2 of the review of Run A2; migration 0090): the number of the parcel photos of a count and the photo a short
  // count's reason asks for. Only the database function `melarc.collection_photos_check` asserts it, for its own statements, at the end of the transaction of whoever writes a count or a
  // photo, so that it reads the count, its photos and the exception of its stop as the system and not as the context the writer happens to be in at the commit. No application context is
  // opened under it, no login may execute the function, and every policy that admits the label names the owner too: a statement of any other login reaches nothing.
  'collection_photo_check',
  // The end-of-transaction checks of a photo intake's parcels (Run D, S1.35b; migration 0103): that the door parcels of an intake are exactly the door photos of its stop, and that a finished
  // intake's count is the number of its parcels that arrived. Only the database functions `melarc.intake_parcel_set_check` and `melarc.intake_parcel_count_check` assert it, for their own
  // statements, at the end of the transaction of whoever opens or moves a parcel or counts an intake, so that they read the intake, its parcels, its stop and the links of its photos as the
  // system and not as the context the writer happens to be in at the commit. No application context is opened under it, no login may execute the functions, and every policy that admits the
  // label names the owner too: a statement of any other login reaches nothing.
  'intake_parcel_check',
  // The names of the receiving side (Run D, S1.35b, OB-S1-106; migration 0106): the one function `melarc.receiving_names` answers staff that read intakes the display names of the parties of the intakes
  // they may see (the vendor, the rider, the officers) and never a phone number. It finds the ids from the rows the caller sees and only then asserts this label for the one statement that reads the
  // names of the rider and officer identities, as the system and as the owner, so that no policy on an identity table has to name the intake tables. No application context is opened under it, and
  // every policy that admits the label names the owner too: a statement of any other login reaches nothing.
  'receiving_names',
  // The vendor's account allowance, for the one derived answer of `getVendorOperationalEligibility` (SLICE-008, S8.17; migration 0145): the allowance row is a global commercial control that only an
  // all-hub reader of vendors may read (data-scope-registry.md section 4.3), and the officer of one hub who asks whether a vendor may book today must be told what that row says without reading it.
  // The one function `melarc.vendor_allowance_state_for_eligibility` judges the caller as staff under `vendor.read` with the organisation's hub in the grant, and only then asserts this label for the one
  // statement that reads the state, as the owner. No application context is opened under it, and the policy that admits the label names the owner too: a statement of any other login reaches nothing.
  'vendor_eligibility',
  // The items a suspension holds (SLICE-008, Milestone D, S8.21; migration 0150): the `order` table is read under no key of staff, so the one function `melarc.create_vendor_suspension_holds` judges the caller (staff under
  // `vendor.suspension.create`, for the open suspension they have just made) and only then asserts this label for the two statements that read the vendor's orders and write their holds, as the system and as the owner.
  // No application context is opened under it, and every policy that admits the label names the owner too: a statement of any other login reaches nothing.
  'vendor_suspension',
  // The question "is this phone number held by the other kind of person" (SLICE-009, Milestone A; migration 0159): a rider's number is never an ad-hoc sender's and the other way round (domain-model.md section 6.8). The two trigger
  // functions `melarc.rider_identity_phone_guard` and `melarc.ad_hoc_sender_phone_guard` take a lock on the number and then assert this label for the one statement that asks the other table whether the number is held, as the owner,
  // and read no column of any row. No application context is opened under it, no login may execute the functions, and the policies that admit the label name the owner too: a statement of any other login reaches nothing.
  'identity_phone_check',
  // Whether a rider holds a pickup run in progress (SLICE-009, Milestone B, D-09-06; migration 0162): a derived fact the record of a rider and the answer of each of its standing acts carry, which refuses nothing. The one function `melarc.rider_holds_run`
  // judges the caller first (staff under a key under which the record of a rider is read and answered, for a rider the caller's own read shows) and only then asserts this label for the one statement that asks whether the rider holds the custody of a run that is `IN_PROGRESS` (the holder of `melarc.run_custody_holder`: the assigned rider, or the receiver of the latest completed handover), as the
  // owner, and reads no column of any run. No application context is opened under it, and the policy that admits the label names the owner too and admits the runs in progress only: a statement of any other login reaches nothing.
  'rider_standing_check',
  // Whether a custody handover of a run took parcels, whichever party took them (SLICE-001 Stage 5, 1c; D-CL2, the Product Owner's decisions of 5 and 8 December 2026; migration 0182): the hold of the system's completion as
  // empty and the case of an officer's close in the hub's name. The one function `melarc.run_custody_parcels_taken` judges the caller first (the run must be one the caller's own read shows) and only then asserts this
  // label for the one statement that asks whether a completed handover of the run recorded parcels taken, as the owner, and reads no column of a handover: a later receiver, in whose acceptance the completion is judged, is
  // no party to an earlier handover and its own read would not show it. No application context is opened under it, and the policy that admits the label names the owner too and admits the completed handovers only.
  'run_custody_check',
  // The production detector of a session that outlived its person's standing or bundle (D-09-23, the Product Owner's decisions of 6 and 7 December 2026; migration 0181; registry §5.1 `worker:session_standing_check`): read by
  // the delivery worker's private metrics endpoint at every read, it counts the sessions no act has ended of a staff member, a rider or a vendor account that is not `ACTIVE`, and the staff sessions issued from a bundle the
  // person no longer holds, and writes nothing. Held by the worker's login through the grant set `melarc_worker_cap_session_standing_check`, whose one privilege is the execution of `melarc.sessions_outliving_access`: a
  // separation and not only a label.
  'session_standing_check',
  // The four state gauges of the delivery day (SLICE-002, the owner's decision 6 of 22 December 2026; migration 0265; OBSERVABILITY_AND_RECOVERY.md section 4.3h; registry §5.1 `worker:delivery_state_gauges`): read by the
  // delivery worker's private metrics endpoint at every read, it counts the parcels held, the loads approved and never received, the reports left open and the parcels held as not recovered, and dates the oldest of each, and
  // writes nothing. Held by the worker's login through the grant set `melarc_worker_cap_delivery_state_gauges`, whose one privilege is the execution of `melarc.delivery_cases_outstanding`: a separation and not only a label.
  'delivery_state_gauges',
  // The recipient's call before dispatch (SLICE-002, task B1; migration 0194): the `order` table is read and written under no key of staff or rider, so the one function `melarc.record_recipient_call` judges the
  // caller first (staff under `dispatch.recipient_confirmation.work` for an order of the caller's hubs, or the rider who holds the call on a draft) and writes the call's own records as the caller, and only then
  // asserts this label for the statements that read the order (its states, the number the call rings, the place in force) and clear it for dispatch, as the system and as the owner. No application context is
  // opened under it, and every policy that admits the label names the owner too: a statement of any other login reaches nothing.
  'recipient_call',
  // The call card (SLICE-002, task B1; migration 0194; openapi.yaml `DeliveryCard`): the one function `melarc.delivery_cards` finds, as the caller, the orders whose confirmation the caller reads (staff by hub
  // under a key of the dispatch domain, or the rider who holds the call) and only then asserts this label for the one statement that reads the card's fields of those orders, as the owner: never the price, its
  // build-up or the declared value. No application context is opened under it, and every policy that admits the label names the owner too: a statement of any other login reaches nothing.
  'delivery_card',
  // The reconciliation of a confirmation with the facts it was given about (SLICE-002, task B4; migration 0200): the writers of a recipient's facts and of the payer end with `melarc.reconcile_recipient_confirmation`,
  // and the trigger that opens a confirmation writes the first version of them; both assert this label for their own statements, as the system and as the owner, after the writer's own checks. No application context
  // is opened under it, and every policy that admits the label names the owner too: a statement of any other login reaches nothing.
  'confirmation_reset',
  // The planning of a delivery run (SLICE-002, task C1; migration 0203): the ready pool, the lock and the judgement of the orders a run takes, and the two counts of a rider's pickups of the day. The definer functions assert this
  // label for their own statements, as the system and as the owner, after they judge the caller; no application context is opened under it, and every policy that admits it names the owner.
  'delivery_plan',
  // A rider's readiness for a day (SLICE-002, task C4; migration 0205): the one verdict, the check-in's reading of the bike held and the open reports of a bike, which are read across hubs because a bike is shared. Asserted by
  // the definer functions for their own statements, as the system and as the owner, after they judge the caller; no application context is opened under it.
  'rider_readiness',
] as const;

export type TaskCapability = (typeof TASK_CAPABILITIES)[number];

export const isTaskCapability = (value: unknown): value is TaskCapability =>
  typeof value === 'string' && (TASK_CAPABILITIES as readonly string[]).includes(value);
